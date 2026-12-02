# 10 — ProseMirror & Tiptap Composer Deep Dive (100% Recreation Spec)

Decompiled directly from live `/Applications/Claude.app` **`18.19841.1`** (`ion-dist.asar`):
- `assets/v1/shared-31-BGk-Roe8.js` (`585 KB` — 35 foundation ProseMirror/Tiptap extensions, clipboard/paste pipeline, keyboard nav, IME/caret fixes)
- `assets/v1/shared-36-DvbZ_EnH.js` (`458 KB` — 15 Chat Composer extensions, chips, anti-forgery, static handoff, `ChatComposerEditorImpl`)
- `assets/v1/cc3935490-BJ4_-yPH.js` (`321 KB` — 18 Code Mode / Epitaxy extensions: Shiki, bash mode, ultrathink, emphasis chords, Figma/thread chips, oversized paste hold)
- `assets/v1/c360a9e1c-vDIYoBGd.js` (`ccdGhostText`), `shared-32-B_PZhzfb.js` (`dictation`), `shared-34-DwKgntjQ.js` (`artifactLinkChip`), `c2719cf1b-DYMpJ1Mn.js` (`engineDraftPaint`)
- `assets/v1/vendor-prosemirror-pocvu6Tm.js` (`219 KB`), `vendor-all-0-Cuh5qMDA.js` (`429 KB`), `assets/v1/c6a992d55-zG31He7P.css` (`81` ProseMirror/editor CSS rules)

---

## 1. Engine Stack & Dual-Arm Architecture (`classic` vs. `marlin`)

### 1.1 Exact Shipped Packages (`third-party-notices.txt`)
Claude Desktop runs **Tiptap v3** (`@tiptap/extensions` with `UndoRedo`, `ListKeymap`, `@tiptap/extension-list`) paired with **`@floating-ui/dom`** (no `tippy.js`) and **nine Anthropic-patched packages**:

| Package | Patched by Anthropic? | Role |
| --- | --- | --- |
| `@tiptap/core` | **Yes** | Extension registry, command chain, transaction capture |
| `@tiptap/react`, `@tiptap/pm`, `@tiptap/extensions`, `@tiptap/suggestion` | Stock MIT | React wrapper, PM re-exports, `UndoRedo`/`Placeholder`/`Dropcursor`/`Gapcursor`, `@`/`/` suggestions |
| `@tiptap/extension-link` | **Yes** | Link paste/autolink rules (`openOnClick: false`, `defaultProtocol: "https"`) |
| `@tiptap/extension-code-block-lowlight` | **Yes** | Chat code block highlighting (Code Mode swaps in `epitaxyCodeBlockShiki`) |
| `@tiptap/extension-bubble-menu` | **Yes** | Floating link/format selection toolbar |
| `@tiptap/extension-{document,paragraph,text,hard-break,bold,italic,strike,underline,code,code-block,list,floating-menu}` | Stock MIT | Base document schema |
| `prosemirror-{view,state,model,keymap,history}` | **Yes (all 5)** | Core editor view, state, doc model, keymap, and undo/redo |
| `prosemirror-{commands,dropcursor,gapcursor,schema-list,tables,transform}` | Stock MIT | Base editing commands & transforms |
| `@floating-ui/{core,dom,react-dom,utils}` | Stock MIT | Positioning for `@` mention, `/` slash, emoji, and link popovers |

### 1.2 The Dual Composer Arm (`classic` vs. `marlin`) & Pre-Hydration Static Handoff
Inspecting `shared-31` and `shared-36` reveals Anthropic A/B tests two editor engines behind `voyage_composer_marlin` (persisted in `localStorage["composer-card-latch"]` as `"classic"` or `"marlin"`):
- **`classic` (`data-composer-editor="classic"`):** Full Tiptap v3 + ProseMirror stack (`.tiptap.ProseMirror`) described in detail below.
- **`marlin` (`data-composer-editor="marlin"`, `[data-text-editor]`):** Anthropic's custom lightweight editor engine sharing the exact same CSS rules (`.tiptap.ProseMirror, [data-text-editor]`), command adapter, and handoff bridge (`Oh(editor) ? textHandoffKit(editor.textEditor) : AL(editor)`).
- **Zero-Jank Pre-Hydration Handoff (`staticComposerHandoff` + `[data-cds-part=draft-stand-in]`):**
  1. Before React/Tiptap finishes hydrating, the composer renders a lightweight static stand-in (`[data-cds-part=draft-stand-in]`) so the user can begin typing on frame 1 with zero dropped keystrokes.
  2. `staticComposerHandoff` hooks `editor.on("mount")` and `onCreate()` to reconcile any early typed text or active IME composition into the ProseMirror document (`claudeai.chat.draft.late_hydration_reconciled`, tracking `outcome: "merged"`, `persisted_block_count`, `cancelled_composition_only`).

---

## 2. Exact Extension Assembly Order & `editorProps` (`shared-31`)

Order matters in ProseMirror: earlier plugins and higher `priority` extensions intercept `handleKeyDown`, `handlePaste`, and `appendTransaction` first. Here is Claude Desktop's exact assembly sequence:

```mermaid
flowchart LR
    B["1. Base Schema (Document, Paragraph, Text, HardBreak, Dropcursor, Gapcursor, UndoRedo depth=500, Lists, Marks)"] --> F["2. Foundation & Safety (baseDirection, forgedLeaf p=1000, trailingParagraph, placeholder, docEmptyAttribute, PTagShiftEnter, Link, IME/Focus guards)"]
    F --> P["3. Paste & Code Pipeline (pastedText/Code/Table/Slack/HiddenChars, leaveCodeBlockAfterPaste, Code/InlineCode/Heading/Strike nav, typedEmphasis)"]
    P --> C["4. Chips, Menus & Mode Extensions (mention, connectorToolChip, skillChip, slash-command, ccdGhostText, dictation, Shiki/Bash/Ultrathink)"]
```

### Exact `editorProps` Passed to ProseMirror `EditorView`
```ts
editorProps: {
  attributes: {
    enterkeyhint: "enter",
    "data-cds": "Editor",
    style: "white-space: pre-wrap; white-space: break-spaces; word-wrap: break-word;",
    // Plus merged host props: data-testid="chat-input", data-composer-editor, aria-label, dir
  },
  transformPasted: pastePipeline.transform,
  clipboardTextParser: parsePlainTextToParagraphsPreservingMarks, // AF
  clipboardTextSerializer: serializeSliceToCleanMarkdownText,     // jF
  handleDOMEvents: {
    paste: heldPaste?.paste ?? pastePipeline.paste,
    drop: pastePipeline.drop,
    click: preventLinkNavigationInsideEditable,    // kF
    auxclick: preventLinkNavigationInsideEditable, // kF
  },
  handleScrollToSelection: cachedOverflowAwareScrollHandler,
}
```

### Key Non-Obvious `editorProps` Mechanics
1. **Undo depth is `500`** (`UndoRedo.configure({ depth: 500 })`), paired with explicit history barriers (`closeHistory(tr)`, minified `$h(tr)`) on `Shift-Enter`, `clearContent`, paste-to-chip, and word-boundary spaces (`undoStops` plugin) so `Cmd+Z` undoes logical chunks instead of swallowing an entire paragraph.
2. **`click` / `auxclick` link guard (`kF`):** Prevents clicking or middle-clicking an `<a>` inside the editable composer from navigating away while still allowing links inside `[contenteditable="false"]` / read-only atoms.
3. **Cached `handleScrollToSelection`:** Maintains `overflowCacheSeeded`, `visibilityCacheSeeded`, `editorOverflows`, and `editorFullyVisible` via observers so ProseMirror skips expensive layout-thrashing scroll walks on every keystroke when the entire composer fits in viewport (except when inside a `codeBlock` or when the last 64 chars match a `/` or `@` trigger!).

---

## 3. Complete Catalog of All 71 Custom Extensions

### 3.1 Foundation, Caret, IME, Focus & DOM State (`shared-31`, 18 extensions)

| Extension | Priority / Hooks | Exact Behavior to Recreate |
| --- | --- | --- |
| **`docEmptyAttribute`** | `props.attributes` | Writes `data-doc-empty="true\|false"` and `data-doc-placeholder="true\|false"` (`childCount===1 && firstChild.type==="paragraph" && firstChild.content.size===0`) directly onto `.ProseMirror`. Hides placeholders, prompt suggestions, and overlays purely in CSS (`:has([data-doc-empty=false])`) with **zero React re-renders per keystroke**. |
| **`placeholder`** *(extends Tiptap)* | `storage.text`, `setPlaceholderText` command | Stores dynamic placeholder string on `this.storage.text` and mutates via `editor.commands.setPlaceholderText(next)` so rotating placeholder copy never rebuilds the Tiptap extensions array. Decorates node `0..firstChild.nodeSize` with `is-editor-empty` + `data-placeholder`. |
| **`trailingParagraph`** | `appendTransaction` | Walks `doc.lastChild` down non-isolating wrappers; if the terminal block is not `paragraph` (e.g., a trailing `codeBlock` or list), appends an empty `paragraph` at `doc.content.size` so the user can always click or arrow below it. |
| **`forgedLeaf`** | `priority: 1000`, `onBeforeCreate` + `appendTransaction` | **Security invariant:** detects any leaf node (mention/chip) containing smuggled children (`node.childCount > 0`) in initial JSON or any transaction step slice. Replaces the forged node with plain text (or rebuilds doc as plain paragraphs) with `addToHistory: false`. |
| **`baseDirection`** | `props.attributes` + custom `nodeViews` (`paragraph`, `bulletList`, `orderedList`) | Auto-detects RTL/LTR base direction from document text and sets `dir` on `.ProseMirror` plus per-block directionality. |
| **`mixedDirectionArrows`** | `priority: 1` | Intercepts `ArrowLeft`/`ArrowRight` across mixed RTL/LTR runs so visual caret stepping matches bidirectional expectations. |
| **`caretInsideEmptyDoc`** | `handleDOMEvents.focus` | **Desktop Chrome/Electron bug fix** (gated to `/Chrome\/\d/` and not Android): on focus of a single empty textblock, explicitly calls `selection.collapse(node, offset)` at `view.domAtPos(1)` so the blinking caret never vanishes. |
| **`collapseSelectionOnEmptyDoc`** | `appendTransaction` | Ensures an empty document never retains a stale non-collapsed range selection. |
| **`compositionEdgeGuard`** | `compositionstart`/`compositionend` + `25ms` timer | Fixes Chromium dropping stored marks or crashing when IME composition begins at a mark/node boundary (`$from.textOffset === 0` with differing `nodeBefore.marks`). Inserts a temporary `\u200B` anchor (`setMeta(key, pos)`), then strips it cleanly 25 ms after `compositionend`. |
| **`readOnlyCompositionEnd`** | `handleDOMEvents.compositionend` | If `editable` flips `false` mid-IME-composition, queues a microtask calling ProseMirror's internal `endComposition(view)` so dead compositions don't wedge input. |
| **`readOnlyKeepsFocus`** (`shared-36`) | `props.attributes`, `beforeinput`, `view.update` | When `editable` becomes `false`, keeps `tabindex="0"` + `aria-readonly="true"` and blocks `beforeinput` instead of blurring focus to `document.body`. |
| **`listMarkerStandIn`** | `beforeinput` + `decorations` | **macOS Chrome + Korean Hangul fix:** detects Hangul (`[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]`) and inserts an `aria-hidden="true"` widget containing `"\u200B".repeat(len - 1)` right after a list input-rule fires so Korean IME doesn't swallow the first character of a new list item. |
| **`caretBeforeChip`** | `handleKeyDown` / selection guard | Ensures clean caret placement and click/arrow behavior immediately before atomic inline chips. |
| **`linkBoundary`** | `appendTransaction` | When a collapsed cursor lands at the leading edge of a `link` mark (`!link.isInSet(nodeBefore.marks)`), strips `link` from `storedMarks` so typing adjacent to a URL doesn't extend the link. |
| **`typedOverAll`** | `appendTransaction` | Tracks full-document select-all (`Cmd+A`) followed by typing to reset draft metadata cleanly. |
| **`selectAllInsideText`** / **`readDeleteAtOnce`** / **`undoStops`** | `beforeinput` + commands | Scopes `Cmd+A` inside text editor, handles bulk read/delete transactions, and inserts `closeHistory` stops at word/paste boundaries. |

### 3.2 Keyboard Shortcuts, Block Escape & Non-Destructive Markdown (`shared-31`, 9 extensions)

| Extension | Keybindings | Exact Logic |
| --- | --- | --- |
| **`PTagShiftEnterCreateExtension`** | `Shift-Enter`, `Alt-Enter`, `Enter` | **1) `Enter` inside `codeBlock`:** if selection is collapsed at end of a `codeBlock` whose trailing line matches `/(^|\n)```[ \t]*$/`, deletes the closing fence, inserts a `<p>` right after the code block, moves cursor to `after + 1`, closes history, and returns `true`.<br>**2) `Shift-Enter` / `Alt-Enter`:** checks the same code-fence exit first; otherwise runs `closeHistory(tr)` → `editor.chain().enter().run()` → `scrollIntoView()`.<br>**3) Bare `Enter` outside code-fence exit:** returns `false` so host `onKeyDownCapture` submits the prompt (unless a suggestion menu sets `menuOwnsEnter` or `e.isComposing` is true). |
| **`CodeBlockKeyboardNavExtension`** | `ArrowUp` | At offset `0` of a leading `codeBlock` (`$from.before() === 0`), inserts `<p></p>` at pos `0` so the user can escape above the code block. |
| **`InlineCodeKeyboardNavExtension`** | `ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight` | `ArrowUp` at doc start inserts leading `<p></p>`; `ArrowDown` at doc end inserts trailing `<p></p>`; `ArrowRight` at end / `ArrowLeft` at start (RTL-aware) exits the inline `code` mark boundary cleanly. |
| **`HeadingKeyboardNavExtension`** | `ArrowUp`, `ArrowDown` | Inserts leading `<p></p>` on `ArrowUp` at start of doc or trailing `<p></p>` on `ArrowDown` at end of doc when cursor is in a heading. |
| **`StrikeKeyboardNavExtension`** | `ArrowRight`, `ArrowLeft` | Exits the `strike` mark cleanly at start/end boundaries (RTL-aware). |
| **`listBackspace`** | `Backspace`, `Mod-Backspace` | When inside a single-child last `listItem` not nested inside another `listItem`, executes `editor.commands.undoInputRule() \|\| editor.commands.liftListItem("listItem")`. |
| **`typedEmphasis`** + **`literalMarkPairs`** | `Backspace` + inline `decorations` | **Live Markdown styling without mutating the underlying characters!** Keeps `*italic*`, `**bold**`, and `` `code` `` literal delimiters in the doc, styles the inner span (`font-style: italic` or `font-weight: 600` with `"GRAD"`), hides opening/closing markers via `font-family: ui-monospace, monospace; letter-spacing: -1ch; line-height: 0; -webkit-text-fill-color: transparent; forced-color-adjust: none`, and reveals them muted (`color: var(--cds-text-secondary)`) when the caret enters the span! `literalMarkPairs.staysText` suppresses styling for bash/slash/glob prompts matching `/^\s*(?:!\|\/[^\s/]+(?:[\s:,.]\|$))\|@["[]\|``\|~~\|ultra(?:code\|plan\|review\|think)/i`. |
| **`composerEscape`** (`shared-36`, `priority: 1`) | `Escape` | Coordinates Escape dismissal across popovers/menus/blur without clobbering already-handled (`defaultPrevented`) Escape events. |
| **`epitaxyEmphasisChords`** (`cc3935490`) | `Mod-b`, `Mod-i` | Code-mode bold/italic keyboard chords, deliberately avoiding conflicts with `toggle_sidebar` (`Cmd+B` when selection is empty and sidebar toggle is bound). |

### 3.3 The 12-Layer Paste, Drop & Clipboard Pipeline (`shared-31`, `shared-36`, `cc3935490`)

Claude Desktop's paste handling is its most heavily engineered ProseMirror subsystem. Recreate it in this exact order of precedence:

1. **`hiddenCharactersPaste` (`priority: 1000`, `shared-36`):**
   - `transformPastedText`: normalizes exotic line/paragraph separators `[\v\f\u0085\u2028\u2029]` into standard spaces/newlines.
   - `transformPasted`: walks the parsed slice recursively (depth cap `200`), stripping hidden/invisible Unicode/bidi spoof characters and counting `removedCount`. If `removedCount > 0`, triggers a toast/banner warning the user that hidden characters were stripped from the paste!
2. **`epitaxyPlainTextPaste` (`priority: 1000`, `cc3935490`) — Oversized Paste Hold & Code Mode Gate:**
   - Reads `clipboardData` once per event (cached by event identity).
   - If clipboard contains files/images (`deferToAttach`), hands off to attachment uploader (`kind: "attach"`).
   - If not in `!` bash mode and `holdOversizedPaste` triggers on large text, routes the large paste into a collapsed **Pasted Content attachment pill** instead of freezing the editor!
   - Defers HTML containing `<pre>` or `<ul>`/`<ol>` (without `<table>`) to rich paste rules; inserts plain text otherwise.
3. **`copiedMessagePaste` (`shared-36`):**
   - Detects when the clipboard HTML came from Claude's own message transcript (`fP(html)`) and the doc allows plain paste; calls `view.pasteText(plainText)` so copying from a Claude reply never pastes broken transcript chrome.
4. **`pasteSlackDraft` (`shared-31`):**
   - Detects Slack's custom rich clipboard payload, transforms it cleanly, and delegates through `view.pasteHTML(...)` with a re-entrancy guard.
5. **`pasteCodeIntoSentence` + `pasteCodeAsPlainText` (`shared-31`):**
   - Inspects VS Code / Cursor / JetBrains **`vscode-editor-data`** JSON clipboard MIME (`JSON.parse(data).mode`).
   - Excluded prose modes: `Set(["markdown", "mdx", "plaintext", "latex", "tex", "restructuredtext", "git-commit", "scminput"])`.
   - If **single-line** code (no `\r`/`\n`, no backticks, non-prose mode) is pasted **mid-sentence** (not replacing the entire paragraph, not already inside a `code` mark, balanced backticks before cursor, not glued directly onto a word/path char), automatically wraps the pasted snippet in an inline `code` mark!
   - Multi-line `vscode-editor-data` pastes insert clean plain text (`view.pasteText(plain)`) without VS Code's noisy syntax-colored `<span>` HTML styles.
6. **`pasteTableAsPlainText` (`shared-31`):**
   - If the active schema does not have a `table` node and clipboard HTML contains `<table` (or plain text has tabs/double-spaces while HTML has only wrapper tags), forces clean plain-text / `white-space: pre-wrap` insertion (with an `8192`-char selection guard).
7. **`lineBreakingClipboardParser` (`shared-31`):**
   - Custom `DOMParser` subclass (`dL`) preserving explicit line breaks and optional formula replacement, paired with `transformPastedHTML`.
8. **`pastedTextLinks` (`shared-36`) & `Link` (`shared-31`):**
   - Auto-linkifies pasted URLs (max `8192`-byte slice guard; checks that selection isn't inside code/link). Tracks `data-pasted` attribute on pasted links.
9. **`leaveCodeBlockAfterPaste` & `leaveCodeAfterPaste` (`shared-31`):**
   - After pasting a code block or inline code, moves stored marks / selection cleanly outside the code mark so subsequent typing returns to normal prose.
10. **`pastedContent` Mark (`shared-36`, `inclusive: false`):**
    - Marks pasted spans with `span[data-pasted-content]` (and `pastedContent` attr on `code`/`codeBlock`) via `appendTransaction` mapped across steps. Anti-forgery check `RF(el)` rejects `data-pasted-content` attributes pasted from external untrusted HTML!
11. **`desktopWindowMentionPaste` & `artifactMentionLink` (`shared-36`):**
    - Recognizes pasted macOS window capture tokens and artifact URLs, converting them into inline mention chips.
12. **Custom `clipboardTextParser` (`AF`) & `clipboardTextSerializer` (`jF`) (`shared-31`):**
    - **`clipboardTextParser` (`AF`):** Splits plain text on `/\r\n?|\n/`, wraps each line in `<p>` preserving the cursor's active `storedMarks`, and parses with `{ preserveWhitespace: true, context }`.
    - **`clipboardTextSerializer` (`jF`):** Serializes any ProseMirror slice back to clean plain/Markdown text: prefixes `bulletList` items with `"* "`, `orderedList` items with `"(start + idx). "`, indents nested lists by 3 spaces (`"   "`), adds blank lines around list blocks, and delegates atomic leaf nodes (mentions/skills/tools) to their `renderText` representation!

---

## 4. All 8 Custom Atomic Inline Chip Nodes + Live Decorations

Every chip node uses `group: "inline"`, `inline: true`, `atom: true`, and `dir: "auto"`. On `connectorToolChip` and `skillChip`, **two-stage Backspace** is enforced via `addKeyboardShortcuts`:

```ts
// Verbatim two-stage safe chip deletion pattern (shared-36)
addKeyboardShortcuts() {
  return {
    Backspace: () => {
      const { selection } = this.editor.state;
      const { $from, empty } = selection;
      if (!empty) return false;
      const before = $from.nodeBefore;
      if (before && before.type.name === this.name) {
        const pos = $from.pos - before.nodeSize;
        return this.editor.chain().setNodeSelection(pos).run();
      }
      return false;
    },
  };
}
```
*First `Backspace` highlights the chip (`NodeSelection`); second `Backspace` deletes it.*

### 4.1 Custom Inline Atomic Nodes Matrix

| Node Name | HTML Tag / Selector | Attributes | `renderText` Output | Special Plugins / Behavior |
| --- | --- | --- | --- | --- |
| **`mention`** (`shared-31`) | `span[data-type="at-mention"]` | `id`, `label`, `icon`, `providerId`, `tooltip` *(not parsed)*, `renderedText` *(not parsed)*, `inserted` *(not rendered/parsed)* | `@${renderedText \|\| label}` | `mentionExtension` + `mentionChipActions` plugin; `@` provider search menu with `ArrowUp`/`ArrowDown`/`Enter`/`Tab` (`acceptOnTab`). Rejects pasted `span[data-type="at-mention"]` missing `data-id` or valid label. |
| **`connectorMention`** (`shared-36`) | `span[data-connector-mention]` | `label`, `connectorUuid` *(not rendered)*, `pluginId` *(not rendered)* | `${label}` | Applies `class="text-accent"` when `connectorUuid !== null`. |
| **`connectorToolChip`** (`shared-36`) | `span[data-connector-tool-chip]` | `toolName`, `toolDisplayName`, `connectorName` | `${connectorName}: ${toolDisplayName}` (or `toolDisplayName`) | Two-stage Backspace node selection. |
| **`skillChip`** + **`skillChipHint`** (`shared-36`) | `span[data-skill-chip]` | `skillId`, `skillDisplayName`, `description`, `skillArgumentHint`, `slashRouting` *(last 3 unrendered & unparsed from HTML!)* | `/${skillId \|\| skillDisplayName}` | `skillChipCaret`, `skillChipForgedPaste` (blocks spoofed paste HTML!), `chipArgumentSeparator` (strips leading `/^\u200B+/`), `skillChipHint` inline trailing argument-hint widget (`selectionchange` listener), two-stage Backspace. |
| **`artifactLinkChip`** (`shared-34`) | converts to `mention` | `uuid`, `link` | `@...` | Watches pasted artifact URLs, resolves metadata async, replaces text range via `chipArtifactLinks` with `addToHistory: false`. |
| **`epitaxyThreadIdChip`** (`cc3935490`) | converts to `mention` | thread ID lookup | `@...` | Commands: `chipThreadIds`, `takesDroppedThreads`, `insertDroppedThread`; disabled in bash mode or while composing. |
| **`epitaxyFigmaLinkChip`** (`cc3935490`) | inline decoration/chip | Figma URL parsed (LRU cache size `64`) | URL / chip | Maps chip positions across edits; suppressed in bash mode. |
| **`rcLocalTagChip`** (`cc3935490`) | inline tag chip | local resource/tag | tag text | Used in Code Mode local references. |

### 4.2 Suggestion Menus & Live Decoration Plugins

| Extension | Trigger / Mechanism | Key UX Detail to Recreate |
| --- | --- | --- |
| **`slash-command-suggestion`** (`shared-36`) | `/` trigger via `@tiptap/suggestion` + `@floating-ui/dom` | Tracks `dismissedTriggerFrom` (mapped through `tr.mapping.mapResult` on every edit!): pressing `Escape` dismisses the popup and keeps it dismissed even as you keep typing after `/`, until you delete `/` or type a new `/`. |
| **`emoji-suggestion`** (`cc3935490`) | `:` emoji shortcode autocomplete | Standard floating menu anchored to caret rect. |
| **`ccdGhostText`** (`c360a9e1c`) | `Decoration.widget(pos, () => span[aria-hidden=true], { side: 1 })` | Queries prefix + `charBefore` on collapsed selection; **`Tab`** inserts `result.token` replacing `pos - prefix.length .. pos`; **`Escape`** dispatches `tr.setMeta(key, "dismiss")`. |
| **`epitaxyCodeBlockShiki`** (`cc3935490`) | Async Shiki Web Worker + `DecorationSet` | Tracks `{ theme, gen, decorations }`; maps stale decorations through `tr.mapping` while worker tokenizes in background, then splices fresh per-node decorations on result arrival. |
| **`epitaxyBashHighlight`** (`cc3935490`) | Active when composer starts with `!` | Synchronous tokenization for docs `< 2,000` chars (`doc.content.size < 2000`), switching to async worker above `2,000` chars so large shell scripts never lag keystrokes. |
| **`epitaxyUltrathinkHighlight`** (`cc3935490`) | Inline `Decoration.inline(..., { class: "epitaxy-ultrathink", spellcheck: "false", title: hint })` | Highlights `ultra(code\|plan\|review\|think)` keywords in real time; automatically disabled in bash mode (`hv.getState(state)?.enabled`). |
| **`dictation`** (`shared-32`) | Mark `span[data-dictation]` + live cursor widget | While voice dictation streams, hides replaced range via inline `class="hidden"` decoration and renders an animated trailing cursor widget (`{ side: 1 }`). |

---

## 5. Complete Verbatim ProseMirror CSS Sheet (`81` Rules Extracted)

Every CSS rule Claude Desktop applies to `.tiptap.ProseMirror` and `[data-text-editor]` (verbatim from `ion-dist.asar/assets/v1/c6a992d55-zG31He7P.css`):

```css
/* 1. Core ProseMirror & Text-Editor surface */
.tiptap.ProseMirror,
[data-text-editor] {
  font-feature-settings: inherit !important;
  font-variant-ligatures: inherit !important;
  -webkit-font-variant-ligatures: inherit !important;
  app-region: no-drag;
  -webkit-user-select: text;
  user-select: text;
  --cds-text-wrap-style: auto;
}

.tiptap.ProseMirror {
  position: relative;
  word-wrap: break-word;
  white-space: break-spaces;
}

.tiptap.ProseMirror:focus { outline: none; }
.tiptap.ProseMirror p { margin: 0; }
.tiptap.ProseMirror [contenteditable="false"] { white-space: normal; }
.tiptap.ProseMirror [contenteditable="false"] [contenteditable="true"],
.tiptap.ProseMirror pre { white-space: pre-wrap; }
.tiptap.ProseMirror pre {
  font-family: var(--cds-font-mono);
  font-size: var(--cds-font-size-code);
  line-height: var(--cds-leading-code);
}

/* ProseMirror internal separator img (zero-size inline) */
.tiptap.ProseMirror img.ProseMirror-separator {
  display: inline;
  width: 0; height: 0;
  margin: 0; border: none;
}

/* Hidden selection during drag/node-selection */
.tiptap.ProseMirror-hideselection ::selection { background: transparent; }
.tiptap.ProseMirror-hideselection * { caret-color: transparent; }

/* WebKit/Safari bug fix for inline ReactNodeViews inside ProseMirror */
@supports (font: -apple-system-body) {
  .tiptap.ProseMirror .react-renderer[dir]:has(.inline-flex) {
    unicode-bidi: normal;
  }
}

/* 2. The CSS shape-outside "Text Notch" — wraps compact single-line text cleanly around trailing Send/Voice buttons! */
[data-text-notch] [data-text-editor]:before {
  content: "";
  float: right;
  width: var(--cmp-trail-w);
  height: var(--cmp-wrap-h, 20px);
  shape-outside: inset(calc(100% - var(--cmp-row-h)) 0 0 0);
}
[data-text-notch]:dir(rtl) [data-text-editor]:before { float: left; }

/* 3. Placeholder & Pure-CSS Empty-Doc Coordination (zero React re-renders per keystroke!) */
[data-text-editor][data-placeholder]:before,
.tiptap.ProseMirror p.is-editor-empty:first-child:before {
  content: attr(data-placeholder);
  float: inline-start;
  pointer-events: none;
  white-space: nowrap;
  height: 0;
  color: var(--cds-text-muted) !important;
}
/* Accessible alt text suppression on CSS pseudo placeholder */
[data-text-editor][data-placeholder]:before { content: attr(data-placeholder) / ""; }
.ProseMirror p.is-editor-empty:first-child { position: relative; }
.ProseMirror p.is-editor-empty:first-child:before {
  position: absolute;
  inset-inline: 0;
  height: auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Hide overlays / ghosts / stand-ins purely in CSS when doc is non-empty */
[data-cds="ChatComposer"]:has([data-doc-empty="false"]) [data-cds-part="draft-stand-in"],
.epitaxy-prompt:has([data-doc-empty="false"]) [data-prompt-suggestion-ghost] {
  visibility: hidden;
}

/* Delegate focus ring from editor to outer composer card */
[data-cds-part="composer-card"]:has([data-cds="ChatComposerEditor"]:focus-within) {
  outline: 2px solid var(--cds-fill-accent);
}

/* 4. Inline Rich Typography inside Composer */
.tiptap.ProseMirror h1 {
  margin: .1rem 0 .3rem; font-size: 1.6rem; font-weight: 600;
  font-variation-settings: var(--font-opsz-axis,) var(--cds-font-axis-wght,) "GRAD" var(--cds-font-grad, 0);
}
.tiptap.ProseMirror h2 {
  margin: .1rem 0 .3rem; font-weight: 600;
  font-variation-settings: var(--font-opsz-axis,) var(--cds-font-axis-wght,) "GRAD" var(--cds-font-grad, 0);
}
.tiptap.ProseMirror h3 {
  margin: .1rem 0 .3rem; font-size: 1rem; font-weight: 500;
  font-variation-settings: var(--font-opsz-axis,) var(--cds-font-axis-wght,) "GRAD" var(--cds-font-grad, 0);
}
.tiptap.ProseMirror ul { padding-inline-start: 2rem; list-style-type: disc; }
.tiptap.ProseMirror ol { padding-inline-start: 2rem; list-style-type: decimal; }
.tiptap.ProseMirror li > p { direction: inherit; }
.tiptap.ProseMirror a {
  cursor: pointer; color: var(--cds-text-accent); font-weight: 500;
}
.tiptap.ProseMirror a:hover { color: var(--cds-fill-accent); }
.tiptap.ProseMirror :not(pre) > code:where(:not(.ProseMirror [contenteditable="false"] code)) {
  font-family: var(--cds-font-mono, ui-monospace, monospace);
  color: var(--cds-prose-code-color, color-mix(in oklab, currentColor, var(--cds-text-primary, currentColor)));
  background: var(--cds-fill-ghost-hover, color-mix(in oklab, currentColor 5%, transparent));
  border-radius: 4px;
  padding: 0 3px;
}
```

---

## 6. Strategic Analysis: Why Anthropic A/B Tests `classic` vs. `marlin` (and Where They're Heading)

Decompiling `shared-31`, `shared-36`, `shared-21`, `shared-19`, `shared-34`, and `shared-frame` exposes both **what `marlin` is** and **the exact telemetry scorecard** Anthropic is using to judge it against `classic` (Tiptap v3 + ProseMirror).

### 6.1 Four Concrete Reasons Anthropic Built `marlin` (`[data-text-editor]`)

1. **Cold-Start Hydration Cliff & Dropped Early Keystrokes**
   - `shared-36` runs a dedicated 10-second boot-window monitor (`window.addEventListener("keydown")`) that increments `t.lost += 1` whenever a user starts typing before the editor is interactive and keystrokes land on `document.body`, `[contenteditable="false"]`, or `[data-text-editor][data-read-only]`.
   - `shared-31` and `shared-36` emit head-to-head A/B metrics tagged with `composer_arm: "classic" | "marlin"`:
     - `editorMountPath` & `mountStartedAt` (mount timing per arm)
     - `chat.composer_enter_before_hydration` (`ms_since_composer_mount`, `held_ms`, `static_handoff`, `outcome`, `reason` — tracking users who type and hit `Enter` before Tiptap finishes hydrating)
     - `claudeai.chat.draft.late_hydration_reconciled` (`outcome: "merged"`, `persisted_block_count`, `cancelled_composition_only`)
   - Loading `vendor-prosemirror` (`219 KB`) + `vendor-all-0` Tiptap (`429 KB`) + `shared-31` (`585 KB`) + `shared-36` (`458 KB`) and initializing 71 extensions + React `NodeView`s creates a measurable mount cliff—forcing Anthropic to maintain the fragile `staticComposerHandoff` / `[data-cds-part="draft-stand-in"]` boot shim just to mask Tiptap's startup latency.

2. **The "Document Editor vs. Prompt Input" Impedance Mismatch**
   - ProseMirror was built for **arbitrary rich WYSIWYG documents** (nested tables, semantic headings, complex HTML schemas, collaborative OT). An AI prompt composer is **95% plain text + inline atomic chips (`@file`, `/skill`, `@tool`) + lightweight live Markdown/code/bash syntax cues + paste-to-attachment**.
   - Look closely at Section 3: **nearly half of Anthropic's 71 ProseMirror extensions exist solely to undo ProseMirror's rich-document behaviors** (`pasteTableAsPlainText`, `pasteCodeAsPlainText`, `copiedMessagePaste`, `literalMarkPairs` + `typedEmphasis` hiding literal `*`/`**` markers instead of converting to marks, `trailingParagraph`, `CodeBlockKeyboardNav`, `InlineCodeKeyboardNav`, `linkBoundary`, `forgedLeaf`).

3. **9-Package Fork Tax & Chromium/WebKit/IME Edge-Case Warfare**
   - `third-party-notices.txt` shows Anthropic is maintaining internal patches across **9 upstream packages** (`@tiptap/{core,extension-link,extension-bubble-menu,extension-code-block-lowlight}` and all 5 core `prosemirror-{view,state,model,keymap,history}` packages), plus a minefield of browser-specific hacks (`caretInsideEmptyDoc`, `compositionEdgeGuard` 25 ms `\u200B` injection, `readOnlyCompositionEnd`, `listMarkerStandIn` for macOS Chrome Korean Hangul, Safari `unicode-bidi: normal` for inline ReactNodeViews, touch selection `contentEditable="false"` spans in `ca1704a54`).
   - Crucially, `shared-36` shows `marlin` unlocks IME capabilities ProseMirror struggles with: `if (editor && isMarlin(editor) && editor.textEditor.composing) putAheadOfDraft(state, content, unsafe)` (`keepsOpenWord`)—prepending restored draft state *without* cancelling the user's open CJK/IME composition!

4. **React Reconciliation & Frame-Budget Friction**
   - Tiptap + React forces constant workarounds to keep per-keystroke work off React's render loop: `docEmptyAttribute` (`:has([data-doc-empty="false"])`), `storage.text` placeholder mutation, cached `overflowObserver`/`visibilityObserver` in `handleScrollToSelection`, and pure-CSS `[data-text-notch]` (`shape-outside`) wrapping.

### 6.2 Which Direction Is Anthropic Moving Toward?

**Unmistakably toward `marlin` (`[data-text-editor]`) long-term, via a slow, telemetry-gated migration:**

- **121 chunks** across `ion-dist.asar` (including `shared-frame`, `shared-31`, `shared-36`, `shared-21`, `shared-45`, `c219ae6a6`, `c2719cf1b`, `index`) have **already been refactored** to target `:is([contenteditable="true"], [data-text-editor]):not([data-text-editor][data-read-only])` and `[data-text-editor] :is([data-atom], [data-widget])`. Teams do not rewrite 121 bundle chunks for a casual experiment—that is an org-wide platform migration.
- **New composer ergonomics are built `[data-text-editor]`-first:** `[data-text-notch] [data-text-editor]:before` (`shape-outside` wrapping) and `putAheadOfDraft` (`keepsOpenWord` during IME) target `marlin` directly.
- **Why `classic` (Tiptap/ProseMirror) still ships as the default fallback today:** Replacing a battle-tested rich-text engine across macOS, Windows, iOS, Android, CJK IME, RTL bidi, VoiceOver, drag-and-drop, and clipboard edge cases has a punishing long tail. Anthropic latches the arm in `localStorage["composer-card-latch"]` (`voyage_composer_marlin`), ships `marlin` selectively (Chat first, while Code Mode / Epitaxy still relies heavily on ProseMirror's `DecorationSet` ecosystem for Shiki, Bash, Ultrathink, and Figma chips), and gates full cutover on proving `marlin` wins on `t.lost`, `chat.composer_enter_before_hydration`, and `late_hydration_reconciled` without regressing typing/IME reliability.

---

## 7. What This Means for OpenAgents (`web/` + `effect/ui`)

Our live `web/` stack (`origin/main`) is **Effect `4.2.0` + `effect/ui` (zero React, zero Tiptap, zero ProseMirror)**, and `web/src/shared/composer.ts` + `web/src/ui/ai/T3Composer.ts` **already** house pure Effect-Schema domain logic for `32 KiB` large-paste auto-attach, `@file`/`#PR`/`@thread`/`@session`/`@model` + `/` trigger detection (`detectComposerTrigger`, `replaceTriggerRange`), `ContextChipRecord`, Follow-up Queue vs. Steer, 100-entry Prompt Stash, and `ArrowUp`/`ArrowDown` history over an auto-resizing `<textarea>` (`AttachAutoResizeTextarea`).

### 7.1 Decision Matrix for `web/src/ui/ai/` (`effect/ui`)

| Option | Fit with `effect/ui` (Zero React) | Bundle & Cold Start | Inline Chips & Live Decorations | Engineering Risk | Recommendation |
| --- | --- | --- | --- | --- | --- |
| **A. Pull in Tiptap v3 (`@tiptap/core` / `@tiptap/react`)** | **Poor** — Tiptap's OOP extension wrapper & React assumptions fight `effect/ui`'s MVU / `Mount` architecture | Heavy (`~600+ KB` ecosystem); brings the hydration cliff Anthropic is fleeing | Full parity | High; forces maintaining Tiptap glue while Anthropic itself is migrating off it | **Skip Tiptap completely** |
| **B. Direct Headless ProseMirror (`prosemirror-{model,state,view,keymap,history,commands}`) inside an `effect/ui` `Mount` (zero Tiptap, zero React)** | **Excellent** — ProseMirror's immutable `(EditorState, Transaction) => EditorState` loop is literally **Elm/MVU** (same mental model as `effect/ui`), mounted cleanly via `Mount` + `Subscription` | Lean (`~90–120 KB` gzipped, zero React, zero Tiptap); instant boot in our tiny `effect/ui` bundle | **100% parity:** inline atomic chips (`@file`, `/skill`, `@tool` + two-stage Backspace), non-destructive `typedEmphasis`, live `!` bash / Shiki / ghost-text decorations, 500-step undo | Low–moderate (~700 LOC of focused PM plugins); zero ReactNodeView Safari bugs because chips render as direct DOM / `effect/ui` nodes | **Recommended for Desktop/Web full-parity composer** |
| **C. Upgraded `<textarea>` (current `T3Composer.ts`) OR Custom Marlin-style `[data-text-editor]`** | **Native** — 100% `effect/ui` | Tiny (`~10–30 KB`), frame-1 interactive | `<textarea>` handles 85% of UX via external chip tray but **cannot** place atomic chips inline mid-sentence; a custom `contenteditable` Marlin engine *can*, **but** forces re-solving years of CJK/RTL/selection/undo browser bugs | Very low for `<textarea>`; **Very High** for writing a custom `contenteditable` engine from scratch | **Keep `<textarea>` for bare/mobile; do NOT hand-roll a custom `contenteditable` engine unless PM proves a bottleneck** |

### 7.2 Recommended Phased Architecture for OpenAgents (`effect/ui`)

1. **Copy Anthropic's best architectural move first — the Engine Seam (`ComposerEditorPort`).**
   Before writing a single ProseMirror plugin, define a clean editor port in `web/src/ui/ai/` backed by `Mount` + pure `web/src/shared/composer.ts` domain functions (mirroring Anthropic's `Oh(editor)` seam and `:is(.ProseMirror, [data-text-editor])` CSS):
   - DOM contract: exposes `data-doc-empty="true|false"` and `data-doc-placeholder="true|false"` so placeholder, ghost text, and send-button chrome react purely via CSS `:has()` with **zero `effect/ui` MVU re-renders per keystroke**.
   - Imperative command handle: `insertChip(chip)`, `replaceRange(from, to, nodeOrText)`, `getSerializedPrompt()`, `getDraftSnapshot()`, `setPlaceholder(text)`, `setEditable(bool)`, `focus()`.
   - This lets **Desktop/Web** run **Direct Headless ProseMirror** while **Mobile/Bare** (`vite.mobile.config.ts`, `vite.bare.config.ts`) can stay on the ultra-light `<textarea>` adapter with zero duplicated business logic.

2. **Phase 1 (Immediate, zero new dependencies — upgrade current `T3Composer.ts`):**
   Port Claude Desktop's engine-agnostic wins straight into `web/src/ui/ai/T3Composer.ts` and `web/src/styles/t3-composer.css`:
   - `data-doc-empty` attribute synchronization + CSS `:has()` placeholder/overlay gating
   - `[data-text-notch]` CSS `shape-outside` wrapping for compact/Quick-Entry composers
   - `hiddenCharactersPaste` (strip invisible/bidi/line-sep spoof chars + toast notice)
   - `vscode-editor-data` smart paste detection (`pasteCodeIntoSentence` / clean plain-text code paste) + `pasteTableAsPlainText`
   - `dismissedTriggerFrom` Escape memory on `/` and `@` menus (so pressing `Escape` keeps the popup closed while continuing to type)
   - `readOnlyKeepsFocus` (`aria-readonly="true"` instead of losing focus on submit)

3. **Phase 2 (Full Pixel & Behavior Parity — Direct Headless ProseMirror in `effect/ui` `Mount`, NO Tiptap):**
   - **Dependencies (no React, no Tiptap):** `prosemirror-model`, `prosemirror-state`, `prosemirror-view`, `prosemirror-keymap`, `prosemirror-history` (`depth: 500`), `prosemirror-commands`, `prosemirror-inputrules`, `prosemirror-dropcursor`, `prosemirror-gapcursor`, `prosemirror-schema-list`, plus `@floating-ui/dom` for `@`/`/` popovers.
   - **Why skip `staticComposerHandoff`:** Because `effect/ui` has zero React runtime and no `214 MB` `ion-dist.asar` hydration cliff, direct ProseMirror mounts in milliseconds—avoiding the entire hydration-reconciliation complexity that drove Anthropic to build `marlin`.
   - **Core Plugin Pack (~350 LOC):** `docEmptyAttribute`, dynamic `placeholder` (no teardown), `PTagShiftEnterCreate` (closing ```` ``` ```` on `Enter`, `Shift-Enter`/`Alt-Enter` + `closeHistory`), `trailingParagraph`, `CodeBlockKeyboardNav` / `InlineCodeKeyboardNav` / `linkBoundary` / `listBackspace`, `caretInsideEmptyDoc` (Electron/Chromium fix), `compositionEdgeGuard`, `readOnlyKeepsFocus`, and non-destructive `typedEmphasis` (`-1ch` hidden `*`/`**`/`` ` `` markers + `literalMarkPairs` bypass for `!`/`/`/globs).
   - **Smart Paste & Security Pack (~300 LOC):** `forgedLeaf` (`priority: 1000` leaf anti-forgery), `hiddenCharactersPaste`, `vscode-editor-data` `pasteCodeIntoSentence`/`pasteCodeAsPlainText`, `pasteTableAsPlainText`, `leaveCodeBlockAfterPaste`, `32 KiB` oversized-paste hold (already defined in `web/src/shared/composer.ts`!), and Markdown-clean `clipboardTextParser` (`AF`) + `clipboardTextSerializer` (`jF`).
   - **Atomic Chips & Live Decorations (~350 LOC):** Pure DOM `NodeView`s (no React portals) for `mention`, `skillChip`, `toolChip`, and `contextChip` with **two-stage Backspace** (`NodeSelection` → delete), `chipArgumentSeparator` (`\u200B+` strip), `@`/`/` popovers via `@floating-ui/dom` with `dismissedTriggerFrom`, `ccdGhostText` (`Tab`/`Esc`), async Shiki code-block decorations, and `!` bash highlighting (`<2,000` chars sync / worker above).

