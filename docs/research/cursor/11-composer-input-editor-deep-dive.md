# 11 — Composer Rich-Text Input Editor Deep Dive (TipTap / ProseMirror & Lexical Bridge)

Source-level dissection of Cursor `3.31.15`'s prompt composer editor architecture inside `workbench.glass.main.js` and `workbench.desktop.main.js`, explaining why Cursor ships **both** TipTap/ProseMirror and Meta Lexical, how `bubbleId:<cid>:<turnUuid>.richText` is serialized into `state.vscdb`, and how every extension, regex recognizer, selection overlay, undo boundary, paste rule, and keyboard state machine works.

---

## 1. Dual-Generation Editor Architecture: Why Both TipTap and Lexical Exist

Inspecting `workbench.desktop.main.js` and `workbench.glass.main.js` uncovers an architectural transition inside Cursor `3.31.15`:

```mermaid
flowchart TD
    subgraph Modern["Modern Agent Composer & Glass (@anysphere/ui — Primary)"]
        PI["PromptInput.tsx + PromptInputEditor.tsx\n(React 19 Compiler + StyleX)"]
        TT["TipTap v2 / ProseMirror Engine\ndoc -> paragraph -> text | mentionNode | commandNode | hardBreak"]
        EXT["Custom Extensions:\nPromptInputKeymap | UndoBoundary | SelectionOverlay |\nMentionOnlyPlaceholder | managedMentions | Slash/Hash/Mention"]
        PI --> TT --> EXT
    end

    subgraph Classic["Classic Workbench Inline Inputs (Legacy SolidJS)"]
        AIS["full-input-box / .aislash-editor-input\n(SolidJS + lexicalReducerService)"]
        LEX["Meta Lexical Engine\nroot -> paragraph -> text | MentionNode (segmented)"]
        AIS --> LEX
    end

    EXT -->|"getSubmitDataFromEditor.ts\nJSON.stringify(doc.toJSON())"| DB[("state.vscdb\nbubbleId:<cid>:<turnUuid>\n{ text, richText, context/mentions }")]
    LEX <-->|"Bidirectional AST Bridge\n(lNn / J3w / hydratePromptInputContent)"| DB
```

1. **Primary Agent & Glass Editor — TipTap / ProseMirror (`PromptInputEditor.tsx`):**
   Powers the v3.31 Agent Composer, Glass multi-agent inputs, and inline human-bubble editing (`.prompt-edit-input .ProseMirror`). On submit (`getSubmitDataFromEditor.ts`), `QBf(doc)` writes `JSON.stringify(doc.toJSON())`—producing the exact ProseMirror `{"type":"doc","content":[{"type":"paragraph","content":[...]}]}` payload observed in `bubbleId:<cid>:<turnUuid>.richText` during our live `gemini-4-neon` trace (`01-storage-and-state-dag.md`).
2. **Legacy Workbench Inline Editor — Meta Lexical (`aislash-editor` + `MentionNode.js`):**
   Retained in `workbench.desktop.main.js` (`lexicalReducerService.registerEditor`) for older SolidJS inline boxes (`full-input-box.compact`, `.bg-composer-follow-up-input-box`). Its `MentionNode` (`JQy`) extends Lexical `TextNode` in `"segmented"` + `directionless` mode and serializes `root.children` with `version: 1` and `typeaheadType` (`Co` enum).
3. **Trusted Types HTML Sanitization (`workbench.html`):**
   TipTap creates `window.__anysphereUiTrustedTypesPolicy` (`anysphereUiPolicy`) for `DOMParser` slice parsing and `ProseMirrorClipboard` for clipboard HTML serialization inside Electron's `require-trusted-types-for 'script'` sandbox.

---

## 2. Complete TipTap Extension & ProseMirror Plugin Pipeline

`PromptInputEditor.tsx` (`lsw`) instantiates TipTap (`immediatelyRender: false`, optional `keeper` attachment with `destroyOnUnmount: false` so switching tabs preserves live editor instances and undo stacks without re-mounting) with **15 coordinated extensions**:

| # | Extension / Plugin Key | Source Module | Exact Responsibility |
|---|---|---|---|
| 1 | `StarterKit` *(stripped)* | `PromptInputEditor.tsx` | Enables `doc`, `paragraph`, `text`, `hardBreak`, `undoRedo`, and (unless `plainText: true`) `bold`, `italic`, `strike`. Explicitly disables `heading`, `link`, `blockquote`, `codeBlock`, `horizontalRule`, `bulletList`, `orderedList`, `listItem`, and `trailingNode`. |
| 2 | `promptInputListMarkers` | `promptInputListMarkers.ts` | Lightweight Markdown `- ` and `1. ` list-marker continuation/indentation (`convertMarkers: true`) without heavy block-DOM nesting issues. |
| 3 | `code` *(custom Mark)* | `prompt-input-code-mark.ts` | Custom backtick code mark (`excludes: "_"`, `inclusive: false`) with live input rule `/(?<=^[^`]*(?:`[^`]*`[^`]*)*)(?<!`)`([^`]+)`(?!`)$/` and paste rule `/(?<!`)`([^`]+)`(?!`)/g` so backticked identifiers style inline without swallowing adjacent typing. |
| 4 | `link` *(extended)* | `PromptInputEditor.tsx` | HTTP(S)-only (`/^https?:\/\//iu`) non-inclusive link mark paired with lazy-loaded `PromptInputLinkMenus.tsx` (`Open` / `Unlink` floating popover). |
| 5 | `promptInputUndoBoundary` | `PromptInputUndoBoundaryExtension.ts` | Dispatches a ProseMirror history `closeHistory` transaction (`DXe(tr)`) via `queueMicrotask` after **every whitespace character** (`/\s/u`) and after every **`paste` or `cut`** `uiEvent`, giving word-by-word `Cmd+Z` granularity instead of clumping entire sentences. |
| 6 | `promptSelectionOverlay` | `PromptSelectionOverlayExtension.ts` | Draws custom `.ui-prompt-input-selection-band` `<div>` rectangles inside an `aria-hidden` `.ui-prompt-input-selection-overlay` layer (via `ResizeObserver` + `getClientRects()` + `24px` blank-line stubs) so text selection across atomic React `mentionNode` chips looks visually seamless. |
| 7 | `promptInputLeadingContent` | `PromptInputEditor.tsx` | Mounts a `contentEditable="false"` `<span class="ui-prompt-input-leading-content">` portal at document position `1` for inline mode/reply prefix badges. |
| 8 | `commandNode` | `Gol` (`ui-prompt-input-command-chip`) | Atomic inline node representing an invoked `/` slash command or skill (`attrs: { id, name, content, type, slashSubject }`). |
| 9 | `mentionNode` | `MentionChipPlugin.ts` (`$ol`) | Atomic inline node (`group: "inline"`, `inline: true`, `selectable: false`, `atom: true`, class `ui-pill ui-prompt-input-mention-chip`) rendered via React `MentionChipNodeView.tsx`. |
| 10 | `managedMentions` | `MentionChipPlugin.ts` (`m2k`) | `appendTransaction` guard that watches controlled chips matching `managedUuidPrefix` (such as auto-attached active-file/selection pills) and re-inserts them if an unintended transaction strips them, while respecting explicit single-chip `Backspace` deletion (`f2k`). |
| 11 | `placeholder` | TipTap `Placeholder` | Applies `.is-editor-empty` when document is empty and IME composition (`lxt.getState`) is inactive; swaps to `focusedPlaceholder` on focus. |
| 12 | `mentionOnlyPlaceholder` | `MentionOnlyPlaceholderExtension.ts` | Applies `.is-editor-mention-only` + `data-placeholder` decoration to the first paragraph when the editor contains **only `@mention` chips and zero user text** (`knw(doc) === false`), keeping placeholder guidance visible right after leading context pills. |
| 13 | `promptInputMentionSuggestion` | `findPromptInputMentionSuggestionMatch.ts` | `@` trigger detector (`200`-char lookbehind window) driving the virtualized `@` context picker. |
| 14 | `promptInputSlashSession` | `recognizeSlash.ts` | `/` trigger detector driving `ComposerSlashMenu.tsx`. |
| 15 | `promptInputHashSession` | `recognizeHash.ts` | `#` trigger detector driving workspace symbol / issue / file-heading suggestions. |
| 16 | `promptInputKeymap` | `PromptInputKeymapExtension.ts` | Master keyboard shortcut, IME guard, list split/lift, history navigation, and submit/forceSubmit dispatcher. |

---

## 3. Atomic Nodes, `TypeaheadType` Catalog & `richText` Serialization

### 3.1 `mentionNode` & `commandNode` ProseMirror JSON Schema

When `PromptInputEditor` serializes a user turn (`getSubmitDataFromEditor.ts`), `w0l(doc)` walks the ProseMirror document (`promptInputPlainTextWalk.ts`) to produce **both** the flat `text` string (with backticks restored around `code` marks and list prefixes `- ` / `1. ` materialized) **and** the structured metadata:

```json
{
  "text": "Compare @apps/desktop/src/main.ts and `/compact` behavior",
  "richText": "{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Compare \"},{\"type\":\"mentionNode\",\"attrs\":{\"uuid\":\"7b9e...\",\"id\":\"7b9e...\",\"label\":\"main.ts\",\"rawText\":\"apps/desktop/src/main.ts\",\"plainText\":\"@apps/desktop/src/main.ts\",\"type\":\"file\",\"secondaryText\":\"apps/desktop/src\",\"payload\":{...}}},{\"type\":\"text\",\"text\":\" and \"},{\"type\":\"code\",\"text\":\"/compact\"},{\"type\":\"text\",\"text\":\" behavior\"}]}]}",
  "commands": [],
  "mentions": [
    {
      "uuid": "7b9e...",
      "label": "main.ts",
      "mentionType": "file",
      "position": 8
    }
  ],
  "hasText": true,
  "hasCommands": false,
  "hasMentions": true
}
```

> **Lazy Serialization Optimization (`XUf` / `csw` in `PromptInputEditor.tsx`):** During live typing (`onUpdate`), Cursor computes `requiresRichTextSerialization = hasCommands || hasMentions || hardBreakCount > 0 || hasMarks || hasOtherNodes || hasLeadingOrTrailingBlankParagraph`. Plain single-paragraph keystrokes skip `JSON.stringify(doc.toJSON())` completely and only pass a lazy thunk `() => memo ??= QBf(doc)` when rich nodes or marks actually exist!

### 3.2 Complete `TypeaheadType` (`Co`) Mention & Context Target Enum

Across `MentionChip` and `MentionNode.js` (`byte 4,470,711`), Cursor supports **26 structured context/command target types**:

| Category | `TypeaheadType` Values | Chip Behavior |
|---|---|---|
| **Workspace Code** | `file`, `folder`, `files_and_folders`, `code` *(symbol/range)*, `current_file` | Seti file/folder icon + basename + muted parent folder (`secondaryText`) + optional `:start-end` line range |
| **Git & PRs** | `git` / `git_commit` (`"commits"`), `git_pr` (`"pr"`), `current_pr`, `pr_diff`, `git_diff` (`"diffs"` — strips `"(Diff with Main)"` into tooltip), `commit_notes` | Injects commit patch, PR description/comments, or working-tree diff |
| **Runtime & Terminals** | `terminal`, `terminal_selection`, `browser`, `playwright_mcp`, `ui_element` (`"ui-element"`) | References `~/.cursor/projects/<slug>/terminals/*.txt` or live DOM/Playwright element selection |
| **Agent Memory & Chats** | `composer` *(Past Chats)*, `agent_store` *(AgentStores file)*, `projects` | Links prior conversation transcripts or persistent `AgentStores` artifacts |
| **External & Media** | `link`, `image`, `mcp_attachment` (`"mcp-attachment"`) | URL fetch card, pasted/annotated image attachment, or MCP resource URI |
| **Slash / Meta Actions** | `cursor_command`, `reset`, `summarize`, `bugbot` *(Agent Review)*, `review_changes`, `open_browser` | Rendered as `commandNode` (`.`ui-prompt-input-command-chip`) or immediate action |

---

## 4. Trigger Regex Recognizers (`@`, `/`, `#`)

Cursor avoids naive `split(" ")` trigger matching, using bounded `200`-character lookbehind slices (`s0l = c0l = m0l = 200`) and cursor-interior range checks (`d < pos && h >= pos`) that **suppress triggers inside `commandNode` chips or mid-word paths**:

1. **Slash Recognizer (`recognizeSlash.ts`):**
   - Must start at start-of-block, after whitespace, or after `(` (`(^|\s|\()`).
   - Single-token command match up to `50` chars (`i0l = 50`), or multi-word command+argument match up to `120` chars (`r0l = 120`):
     `/(^|\s|\()([\/]((?:[^\/,\+\*\?\$\@\|#\{\}\(\)\^\-\[\]\\!%'"~=<>:;\n\s](?:\.[ |$]| |[...]|)){0,120}))$/`
   - Rejects relative filesystem paths like `/..` or leading punctuation via `bBf = /(?![._-])[\p{P}\p{S}]|\.\./u` so pasting `/Users/foo` or `../bar` doesn't hijack typing.
   - Pressing `Escape` calls `dn.markDismissedByEscape()`, suppressing re-popup at that exact trigger offset until the user moves or deletes the `/`.
2. **Hash Symbol Recognizer (`recognizeHash.ts`):**
   - Matches `#` after `(^|\s|\()` up to `50` chars (`l0l = 50`), stripping trailing sentence punctuation (`/[,!?)\]}'":;\n<>]+$/`) so `#MySymbol,` still resolves `MySymbol`.
3. **Mutual Exclusion:** Opening `@` (`onStart`/`onUpdate`) explicitly calls `_i()` and `Ni()` to close any open `#` or `/` popovers, while `onUpdate` calls `clearIfTriggerRemoved(doc)` on all three controllers whenever an edit deletes their trigger character.

---

## 5. Keyboard Shortcut & Submit State Machine (`PromptInputKeymapExtension.ts`)

`PromptInputKeymapExtension.ts` (`Dnw`) implements a subtle priority cascade across suggestion popovers, list items, history navigation, and submit modes:

| Keybinding | Guard / Condition | Exact Action |
|---|---|---|
| `Enter` | `!isMenuOpen() && !shouldSubmitOnModEnter() && canSubmit()` | Calls `submitFromDoc(doc)` (`submitEntry: "keyboard"`, `submitRequestedAt: performance.now()`). If a suggestion menu is open, returns `false` so the menu consumes `Enter` to insert the highlighted chip. |
| `Mod-Enter` | `!isMenuOpen() && canSubmit()` | When `submitOnCmdEnter` is enabled, normal submit; when `Enter`-to-submit is active (e.g., while agent is streaming and `Enter` queues), passes **`{ forceSubmit: true }`** to bypass queueing and steer/submit immediately! |
| `Mod-Alt-Enter` | `!isMenuOpen() && canSubmit() && shouldSubmitOnModEnter()` | Force-submits (`{ forceSubmit: true }`) for users configured in `Cmd+Enter` mode. |
| `Shift-Enter` | Always | Closes undo history group (`DXe(tr)`), lifts empty `listItem` or splits non-empty `listItem` (otherwise inserts `hardBreak` / newline via `S2k`), closes undo group again, and schedules `requestAnimationFrame(() => view.dispatch(tr.scrollIntoView()))`. |
| `Escape` | 3-stage priority | **1.** If `@` / `/` / `#` menu is visible (`isMenuVisible()`), returns `false` so the menu dismisses itself and records `markDismissedByEscape()`. **2.** Otherwise runs `onEscape()` (cancels inline bubble edit or blurs/stops). **3.** If `releaseUnusedEscape()` is true, lets Electron workbench handle `Escape`. |
| `ArrowUp` / `ArrowDown` | `!isMenuOpen() && selection.empty && isSelectionAtTextblockBoundary(dir)` | Only when the caret is at the very start of the first textblock (`up`) or very end of the last textblock (`down`) (`JBf` in `isSelectionAtTextblockBoundary.ts`) does it fire `onFurtherArrowUp` / `onFurtherArrowDown` (e.g., editing the previous sent user bubble or navigating queued items). |
| `Ctrl-Alt-ArrowUp` / `Down` *(macOS)* | `!isMenuOpen()` | Cycles per-session and global composer prompt history (`use-prompt-history.react.js`), snapshotting the unsent draft in `o.current` at index `-1` and restoring it cleanly when pressing `Down` past index `0`. |
| `Backspace` *(at pos `<= 1`)* | `selection.empty && from <= 1` | Undoes active list input rule first; otherwise invokes `onBackspaceAtStart` (e.g., popping/focusing preceding header attachment). **Key-repeat guard:** a capture-phase `keydown` listener blocks `event.repeat === true` on `Backspace` at `pos <= 1` so holding `Backspace` to clear text never accidentally deletes attached pills/images! |
| `Home` / `End` *(macOS)* | `iie() && !isMenuOpen()` | Overrides macOS's default document-top/bottom `Home`/`End` behavior to move/extend selection along the current visual line (`Rnw`). |
| `Mod-b` / `Mod-i` / `Mod-u` | `plainTextRef.current === true` | Swallowed (`return true`) when `plainText` mode is active so rich-text marks cannot be toggled. |

---

## 6. Clipboard, Paste & Drag-and-Drop Pipeline

`PromptInputEditor.tsx` (`editorProps.handlePaste`) and `promptInputClipboardSerialize.ts` implement a 5-stage paste & drop pipeline:

1. **Image Clipboard Interception:** Checks `clipboardData.files` for `file.type.startsWith("image/")`. If present and the composer is unlocked, calls `preventDefault()` and routes the `File[]` directly into `PromptInputImageGrid.tsx` (`onImageDrop(images, "paste")`), supporting inline `PromptInputImageAnnotation.tsx` markup.
2. **Lossless Rich-Chip Copy/Paste (`promptInputClipboardSerialize.ts`):**
   - Standard clipboard `text/plain` loses structured `mentionNode` / `commandNode` payloads (`uuid`, `filepath`, line ranges).
   - When copying inside `PromptInput`, `ZBf` serializes clean plain text to the OS clipboard while `nUf(plainText, docSliceJson)` caches the ProseMirror JSON slice in memory (`gvs`, `Jen`) if it contains any `mentionNode` or `commandNode`.
   - On paste (`rUf(editor, pastedPlainText)`), if `pastedPlainText === gvs`, Cursor bypasses plain-text parsing and re-inserts the exact atomic `mentionNode` / `commandNode` JSON nodes intact!
3. **HTML Unwrapping & Trailing-Newline Normalization:**
   - `transformPastedText` strips trailing newlines (`text.replace(/\n+$/, "")`) so copying a line from an editor or terminal doesn't leave an unwanted blank line below the cursor.
   - `transformPastedHTML` unwraps single-paragraph `<meta ...><p>...</p>` clipboard wrappers so pasting inline into an existing sentence never splits the paragraph.
   - Multiline pastes automatically trigger `_t.current(true)` (`setNeedsExpansion(true)`) and append a ProseMirror undo boundary (`DXe(tr)`).
4. **IDE Drag-and-Drop Forwarding (`workbench.desktop.main.js` & `glass-cloud-prompt-attachments.js`):**
   - Dragging files from the VS Code Explorer, editor tabs, or OS Finder over `.full-input-box` / `.ui-prompt-input__container` sets `data-dragging="true"` (`2px` accent halo) and converts files/selections into `mentionNode` chips (`use-file-drop-mentions.react.js`).
   - Dropping directories (`webkitGetAsEntry().isDirectory` in `glass-cloud-prompt-attachments.js`) recursively reads non-hidden entries sorted lexicographically, capping folder expansion at **`20` files** (`msr = 20`) with a toast warning if truncated.

---

## 7. Verbatim Editor & Selection Overlay CSS Rules

```css
/* ProseMirror Core & Read-Only Wrapping */
.composer-human-message-container .ui-prompt-input-editor .ProseMirror {
  min-height: auto;
}

.composer-human-message-container .composer-human-edit-filled .prompt-edit-input .ProseMirror {
  font-size: var(--conversation-text-font-size, var(--cursor-font-size-transcript, 15px));
  line-height: var(
    --conversation-text-line-height,
    var(--conversation-line-height, var(--cursor-line-height-transcript, 24px))
  );
  padding: var(--composer-human-edit-text-padding-block) var(--composer-human-edit-text-padding-inline);
}

.composer-human-message-container .ui-prompt-input-tiptap-readonly .ProseMirror,
.composer-human-message-container .ui-prompt-input-tiptap-readonly__content,
.composer-human-message-container .ui-prompt-input-tiptap-readonly__content p {
  overflow-wrap: break-word;
  white-space: break-spaces;
  word-break: break-word;
}

/* Mention Chip Sizing Slots */
.ui-prompt-input-mention-chip {
  --mention-chip-label-font-size: var(--cursor-font-size-sm); /* 12px (or 1em inline) */
  --mention-chip-label-line-height: var(--cursor-line-height-base); /* 18px */
  --mention-chip-line-range-font-size: min(1em, var(--cursor-font-size-base));
  --mention-chip-padding-x: var(--cursor-spacing-2); /* 8px */
  --mention-chip-padding-y: 0;
}

/* Placeholder Opacity & Single-Line Compact Input Mode */
.ui-prompt-input {
  --cursor-placeholder-opacity: .77;
}

.full-input-box.compact .aislash-editor-input {
  overflow: hidden !important;
  overflow-wrap: normal !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
  width: 100%;
  word-break: normal !important;
}

.full-input-box.compact .aislash-editor-input br {
  display: none !important;
}

/* Blurred / Read-Only Mention Close-Button Suppression */
.aislash-editor-input-readonly .mention .mention-file-wrapper > .codicon.codicon-close,
.aislash-editor-input:not(:focus-within) .mention .mention-file-wrapper > .codicon.codicon-close,
.aislash-editor-input-readonly .mention .mention-codicon-wrapper > .codicon.codicon-close,
.aislash-editor-input:not(:focus-within) .mention .mention-codicon-wrapper > .codicon.codicon-close {
  display: none !important;
}
```
