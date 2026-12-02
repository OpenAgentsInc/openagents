# 04 — Rich-Text Editor & Keyboard/Command Interaction Engine

Linear's rich-text editor powers Issues, Comments, Documents, Project Updates, Code Reviews, and Agent Conversations from a **single shared ProseMirror + Yjs engine** (`startup-entry.DvUyLPRT.js`, `startup-entry-vendor.-BBpTA-s.js`, `startup-root.De7qLLlo.js`). Unlike Cursor (which migrated from Meta Lexical to TipTap v3), Linear builds **directly on `prosemirror-model` / `prosemirror-view`** with a custom class-based Extension system (`extends Bx`), `Y.Doc` CRDT collaboration, Lowlight syntax highlighting (`DiffLowlightGrammars.859PS_qZ.js`, `CodeBlockGrammars.D_5eA_65.js`), and KaTeX math rendering.

---

## 1. Complete ProseMirror Schema (`52` Nodes, `12` Marks — `startup-entry.DvUyLPRT.js` @ `160,853` & `329,056`)

Constructed via `new Schema({ nodes: Nf, marks: Zc })`, with every attribute explicitly tagged `public: true | false | "rewritten"` via helper `D({...})` to control public/external serialization and URL rewriting!

### 1.1 All `52` Schema Nodes (`Nf`)

| Category | Node Names | Architectural Highlights |
| --- | --- | --- |
| **Document & Core Text (8)** | `doc`, `paragraph`, `title`, `heading`, `blockquote`, `horizontal_rule`, `hard_break`, `text` | `doc` allows `marks: "inlineComment"` at block level! `title` restricts `marks: "code"`, `defining: true`, `selectable: false`, rendered as `<div role="heading" aria-level="1">`. |
| **Lists & Collapsibles (7)** | `bullet_list`, `ordered_list`, `list_item`, `todo_list`, `todo_item`, `collapsible_section`, `collapsible_heading` | `todo_item` uses `--editor-todo-checked-opacity` & `--editor-todo-checkmark-image`; `collapsible_section` pairs with `collapsibleSectionPasteContainment` plugin. |
| **Rich Blocks (7)** | `callout`, `code_block`, `diagram`, `diagram_source`, `math_block`, `math_source`, `table` | `diagram`/`diagram_source` (Mermaid) and `math_block`/`math_source` (KaTeX) split rendered preview from editable source node! |
| **Media & Uploads (8)** | `pending_file`, `file`, `image`, `inline_image`, `image_group`, `video`, `audio`, `pastedText` | `pending_file` is an atomic optimistic upload placeholder (`uploadId`, `blobUrl`, `width`, `height` marked `public: false`) swapped seamlessly on upload completion. `image_group` lays out multi-image galleries. |
| **Embeds & Insights (7)** | `embed`, `iframe`, `figma`, `entityEmbed`, `insight`, `insight_group`, `insight_row`, `insight_column` | First-class Figma URL parsing & live refresh (`data-figma-embed`, `data-figma-refresh`) and embedded Linear Insights charts. |
| **Mentions & Inline Entities (7)** | `suggestion_userMentions`, `issueMention`, `documentMention`, `entityMention`, `emoji`, `date`, `variablePlaceholder` | Live-hydrated via `mentionHydration` and `emojiHydration` plugins; `variablePlaceholder` supports issue templates. |
| **Code Review & Agent Nodes (5)** | `codeSelectionLine`, `codeFileMention`, `pullRequestCommentPrompt`, `githubCodeEmbed`, `pullRequestSuggestion` | Embeds GitHub code snippets, multi-line code selections, PR review suggestions, and file mentions (`spellcheck="false"`). |
| **Forward-Compatibility Fallbacks (2)** | `unsupported_block_node`, `unsupported_inline_node` | **Critical CRDT/schema invariant:** Unknown nodes written by newer Linear clients parse into lossless round-trip placeholder nodes instead of being dropped or corrupting Yjs state! |

### 1.2 All `12` Schema Marks (`Zc`)

| Mark | Key Schema Rules |
| --- | --- |
| **`highlight`** | `attrs: { color }`, `<mark data-highlight="<color>">` supporting 7 Orbiter hue families (`--editor-highlight-{blue,green,orange,purple,red,teal,yellow}-{bg,selection,text}`). |
| **`link`** | `inclusive: false`, `attrs: { href (public: "rewritten"), noEmbed }`, `rel="noopener noreferrer nofollow ugc"`, auto-sets `spellcheck="false"` for file-mention links. |
| **`code`** | `excludes: "em underline strong code"`, parses both `<code>` and `div.notion-inline-code-container` (seamless Notion clipboard paste!). |
| **`em`**, **`strong`**, **`strike`**, **`underline`** | Standard inline formatting marks. |
| **`placeholder`** | `<span class="template-placeholder" spellcheck="false">` for fillable template slots. |
| **`inlineComment`** | Anchors threaded inline comments across text and block selections (`inlineCommentsPlugin`, `inlineCommentClipboard`, `allowInReadonly: true`). |
| **`attribution`** | Tracks author/agent provenance (`--attribution-*` vars). |
| **`citation`** | Inline AI/source citation badges. |
| **`word`** | Granular word-level mark used for streaming/diff/highlighting mechanics. |

---

## 2. Complete Named ProseMirror Plugin Catalog (`50` Plugins in `startup-root.De7qLLlo.js`)

| Subsystem | Named Plugins |
| --- | --- |
| **Tables (9)** | `tableColumnResizing`, `tableDimensionsPlugin`, `tableDragPlugin`, `tableOverhang`, `TableCellMoveMapping`, `TableControlsPlugin`, `TableKeyboardSelectionPlugin`, `TableMenuAction`, `TableRepair`, `TableRowSpanBorders`, `tsvTablePaste`, `contentAwareTablePaste` |
| **Clipboard & Smart Paste (11)** | `PasteHandler`, `PastedContent`, `PasteErrorLogging`, `PostPasteBlockSelection`, `TodoListPaste`, `calloutPaste`, `collapsibleSectionPasteContainment`, `crossWorkspaceAssetPaste`, `externalImagePaste`, `imagePaste`, `slackEmojiPaste`, `inlineCommentClipboard` |
| **Code Blocks & Links (6)** | `CodeBlock`, `CodeBlockControls`, `CodeBlockQrCode`, `codeConvert`, `codeTripleClick`, `LinkSelection`, `LinkStickyEdit`, `commentLinkEmbeds` |
| **Collaboration, Diffs & AI Agents (5)** | `docDiffPlugin`, `agentChangesHighlight`, `collab-remote-selection`, `handleCollabScroll`, `inlineCommentsPlugin` |
| **Cursors, Focus & UX Polish (9)** | `atomic-node-fake-cursor`, `fakeCursor`, `EditorEditable`, `EditorFocus`, `EditorSelecting`, `EditorPrinting`, `EmptyPlaceholder`, `Placeholder`, `dragDropEmptyParagraphCleanup` |
| **Hydration & Suggestions (4)** | `mentionHydration`, `emojiHydration`, `suggestionContext`, `CreateIssue` |

**Standout engineering details from this plugin list:**
1. **`atomic-node-fake-cursor` & `fakeCursor`:** Renders a custom blinking caret next to atomic nodes (mentions, images, embeds) where native Chromium contenteditable carets disappear or jump.
2. **`tableOverhang`:** Lets wide Markdown tables gracefully overhang the standard prose column (`width: calc(100% + var(--table-overhang-left-effective) + var(--table-overhang-right-effective))`) without breaking the `80ch` reading width of surrounding paragraphs.
3. **`codeTripleClick`:** Overrides browser triple-click inside code blocks so it selects the current code line instead of the entire `<pre>` block.
4. **`crossWorkspaceAssetPaste` & `slackEmojiPaste`:** Automatically re-uploads assets pasted across workspaces and converts `:slack_emoji:` shortcodes on paste.
5. **`docDiffPlugin` + `agentChangesHighlight`:** Renders live inline and block additions/deletions inside ProseMirror (`.editor-extension-diff`, `.agent-changes-highlight-change`) with a toggleable `[data-agent-changes-highlight-mode=previous]` state and animated fade-in (`editor-diff-code-addition-color-change` peaking at `40%` alpha at `70%` keyframe, settling at `30%`).
6. **Streaming Markdown Fade-In (`_mdStreamFadeIn_18nqr_1`):** Incoming agent Markdown chunks fade in smoothly (`opacity: 0 → 1`) via `[18nqr]` `._mdStream` without layout jumps.

---

## 3. Editor CSS Architecture (`120` `--editor-*` Variables & `26` Classes)

Linear decouples the editor from global theme variable names by mapping Orbiter tokens onto **`120` scoped `--editor-*` CSS custom properties** inside `Cr(theme)`:
- **Surfaces & Hairlines:** `--editor-surface-background`, `--editor-bg-base`, `--editor-bg-sub`, `--editor-bg-shade{,-hover}`, `--editor-hairline` (`thinPixel`), `--editor-bg-border-thin`, `--editor-border-solid{,-hover}`.
- **Typography & Rhythm:** `--editor-font-size`, `--editor-font-weight`, `--editor-line-height`, `--editor-letter-spacing`, `--editor-h1`..`h6-{font-size,line-height}`, `--editor-block-spacing{,-small,-large}`, `--editor-last-invisible-paragraph-spacing`.
- **Safe-Area Drag Handles & Toolbars:** `--editor-safe-area`, `--editor-safe-area-control-size`, `--editor-safe-area-control-hit-area`, `--editor-toolbar-reveal-delay`, `--editor-toolbar-fade-duration`.
- **Inline Diffs & Comments:** `--editor-diff-addition-color`, `--editor-diff-block-addition-background`, `--editor-diff-deletion-background`, `--editor-comment-outline{,-active}`, `--editor-comment-overlay{,-active}`, `--editor-comment-underline`.
- **Syntax Highlighting:** 7 theme-harmonized `--editor-hljs-{blue,blue-light,green,orange,pink,red,yellow}` tokens.

---

## 4. Keyboard-First, Command Menu & Native Tactile Interaction Engine

Linear's "speed of thought" UX combines four coordinated layers:

1. **Unified Action & Shortcut Registry (`109` `CommandMenu` / `104` `KeyboardShortcut` call sites in `startup-root.De7qLLlo.js`):**
   - Every user mutation (status change, assignee, label, navigation, theme switch, agent action) is registered as a single Action with metadata, availability predicate, icon, and keyboard shortcut.
   - The same registry automatically populates **single-key / chorded shortcuts**, **context menus**, **hover tooltips** (showing `<kbd>` badges), and the **`Cmd+K` Command Menu**—guaranteeing shortcuts never drift out of sync with menus.
2. **Global macOS Command Menu Window (`out/preload/index.js`):**
   - Linear Desktop exposes `openCommandMenu`, `commandMenuAvailabilityChange`, `commandMenuReady`, `commandMenuClosed`, `commandMenuFinished`, and `setCommandMenuShortcutRecording` over IPC, allowing a system-wide floating palette outside the main window.
3. **Focus-Aware Hover & Keyboard Handoff:**
   - Menu inputs (`data-action-menu-input`) call `requestFocus()` on pointer enter and `yieldFocus()` on pointer leave (only when `e.buttons === 0`), preventing pointer-vs-keyboard tug-of-war.
   - `data-selected` vs. `data-focused` remain distinct DOM attributes so arrow-key traversal never clobbers multi-select state.
4. **Native macOS Tactile Feedback (`@linear/desktop-haptics`, `@linear/desktop-force-press`, `@linear/desktop-swipe-navigation`):**
   - Subtle Taptic Engine clicks (`generic`, `alignment`, `levelChange`) with a `50ms` rate-limiter give drag-to-reorder, column snapping, and Force Touch shortcuts physical weight without feeling gimmicky.
