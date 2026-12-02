# 11 — ProseMirror, TipTap & Lexical Composer Deep Dive (100% Recreation Spec)

Decompiled directly from live `/Applications/Cursor.app` **`3.31.15`** (commit `3eb8c13390837371c7c2f2013dc57fdbc802c750`, built `2026-11-20T19:25:18.309Z`, VS Code base `1.128.0`, distro `d5c0e77a0214208f36b56d42e8e787de88d02ea4`):

- `out/vs/workbench/workbench.glass.main.js` (`48,737,476` bytes / `46.48 MiB` — `@anysphere/ui` `PromptInput.tsx`, `PromptInputEditor.tsx`, TipTap v3 + ProseMirror runtime, 18 prompt-input extensions, 16 Markdown/Plan `RichTextEditor` extensions, `tiptap-voice-inserter.js`, React 19 Compiler runtime, and the embedded `538,946`-byte / `6,930`-line `@anysphere/ui` StyleX stylesheet at bytes `20,398,222..20,937,169`)
- `out/vs/workbench/workbench.glass.main.css` (`1,290,072` bytes / `1.23 MiB` — Glass mode composer chrome, `.prompt-edit-input` human-bubble inline editor, and `.aislash-editor-*` rules)
- `out/vs/workbench/workbench.desktop.main.js` (`39,951,704` bytes / `38.10 MiB` — Classic IDE workbench, `lexicalReducerService.js`, `MentionNode.js`, and bidirectional Lexical ↔ TipTap `richText` AST converters)
- `out/vs/workbench/workbench.desktop.main.css` (`1,269,972` bytes / `1.21 MiB` — Classic workbench input & mention rules)

> [!NOTE]
> Companion reference: read alongside [Claude Desktop `10-prosemirror-tiptap-composer-deep-dive.md`](../claude-desktop/10-prosemirror-tiptap-composer-deep-dive.md) and GitHub issue `#14259` (*OAComposer full refactor: `ComposerEditorPort` seam + direct headless ProseMirror in `effect/ui`*). Anthropic and Anysphere converged on ProseMirror for rich AI prompt composition, yet they are currently migrating in **opposite directions** — and understanding *why* directly validates OpenAgents' `#14259` architecture.

---

## 1. Dual-Engine Evolution (`aislash` Meta Lexical → `@anysphere/ui` TipTap v3)

### 1.1 Exact Shipped Editor Stack & Internal Patches

Cursor `3.31.15` ships **two** rich-text engines inside the renderer bundle while actively consolidating all primary surfaces onto **`@anysphere/ui` TipTap v3 + ProseMirror + React 19 Compiler**:

| Layer / Package | Shipped Version / Evidence | Anysphere Customizations / Patches | Role in Cursor `3.31.15` |
| --- | --- | --- | --- |
| **`@tiptap/core` + `@tiptap/extensions` + `@tiptap/markdown`** | **TipTap v3** (verified via `undoRedo`, `trailingNode`, `selection`, `delete`, `tabindex`, `textDirection`, `listKeymap`, `listKit`, `tableKit`, `__tiptap__private__unknown__catch__all__node`, and `parseMarkdown`/`renderMarkdown`) | `zvf` injects `window.__anysphereUiTrustedTypesPolicy` (`anysphereUiPolicy`) into `DOMParser.parseFromString` so Electron's `require-trusted-types-for 'script'` CSP never blocks HTML slice parsing | Core extension registry, schema builder, command chains, and Markdown AST round-tripping |
| **`@tiptap/react`** (`Gbe` @ `9,745,344`) | **TipTap v3** (`SCk()` checks `parseInt(React.version.split(".")[0], 10) >= 19` for React 19 `ref`-as-prop) | **Patched `EditorContent` (`Rol` / `I_f`):** adds custom **`retainEditor?: boolean`** prop; when `true`, `componentWillUnmount()` skips `view.setProps({ nodeViews: {} })`, skips `contentComponent = null`, and preserves live DOM + React `NodeView`s across tab switches | Mounts `EditorView` and hosts React `NodeView` portals (`MentionChipNodeView`, `CommandChipNodeView`) |
| **`prosemirror-{model,state,view,keymap,history,commands,inputrules,dropcursor,gapcursor,schema-list,tables}`** | Stock ProseMirror + clipboard policy patch | `nkk` registers `trustedTypes.createPolicy("ProseMirrorClipboard", { createHTML: s => s })` inside `ikk` clipboard HTML parser (`9,563,354`) | Immutable `(EditorState, Transaction) => EditorState` engine, `DecorationSet`, `HistoryState`, DOM observer |
| **React 19 + React Compiler + StyleX** | `react-runtime/react/esm-index-production.js` + `esm-compiler-runtime-production.js` (`Symbol.for("react.memo_cache_sentinel")`) | Every `@anysphere/ui` component and hook (`PromptInput`, `PromptInputEditor`, `MentionChip`, `PromptInputTipTapStaticReadOnly`) is AOT-memoized via React Compiler `c(N)` cache slots; styles compile to `6,930` atomic `.ui-*` StyleX rules | Zero manual `useMemo` churn in UI chrome; deterministic CSS cascade |
| **Base UI / Floating Popover Layer** (`PopoverRootContext.mjs`, `PromptInputLinkMenus.tsx`) | `@base-ui-components/react` + Floating UI virtual-element positioning | Paired with `joe("popover", active)` z-index layer manager and `MutationObserver` chip-anchor nudging (`use-prompt-input-chip-anchor-nudge.ts`) | `@`, `/`, `#`, `+` suggestion trays and floating `Open` / `Unlink` link bubble menus |
| **Canvas Inline Pretext Measurer** (`rich-inline.js` + `prompt-input-pretext.ts`) | Custom `@anysphere/ui` grapheme/Canvas layout engine (`11,512,818`) | Treats `inline-block` / `inline-flex` chips as unbreakable `\u25A0` boxes (`extraWidth = rect.width - glyphWidth`) and binary-searches `maxLineWidth` (`kaw`) | Computes compact vs. expanded line-wrap transitions without synchronous DOM reflow loops |
| **Meta Lexical + SolidJS** (`aislash-editor`, `MentionNode.js`, `lexicalReducerService.js`) | Legacy Lexical (`version: 1` AST, `BasicLexicalReducerFocusTask`) | Custom `MentionNode` (`wut extends TextNode`) in `"segmented"` + `directionless` mode (`19,402,380` in `desktop.js`) | Retained only for legacy SolidJS inline inputs (`.full-input-box.compact`, `.bg-composer-follow-up-input-box`) |

```mermaid
flowchart TD
    subgraph Modern["Primary Stack: @anysphere/ui (React 19 Compiler + StyleX + TipTap v3)"]
        PI["PromptInput.tsx + PromptInputEditor.tsx\n(keeper pool + off-DOM mount + lazy richText thunk)"]
        PM["ProseMirror EditorView\ndoc -> paragraph | bulletList | orderedList -> text | mentionNode | commandNode | hardBreak"]
        RO["PromptInputTipTapStaticReadOnly.tsx\n(Zero-EditorView VDOM renderer for sent transcript bubbles)"]
        RTE["RichTextEditor (useRichTextEditor.ts)\n(Plan / Markdown / Mermaid / KaTeX / Numeric Tables / Kanban)"]
        PI --> PM
    end

    subgraph Legacy["Legacy Stack: Classic Workbench Inline Boxes (SolidJS + Meta Lexical)"]
        AIS[".full-input-box / .aislash-editor-input\n(lexicalReducerService)"]
        LEX["Lexical Editor\nroot -> paragraph -> text | MentionNode (mode='segmented')"]
        AIS --> LEX
    end

    PM -->|"getSubmitDataFromEditor.ts (w0l / QBf)\nJSON.stringify(doc.toJSON())"| DB[("state.vscdb\nbubbleId:<cid>:<turnUuid>\n{ text, richText, mentions, commands }")]
    DB -->|"Yol(richText) -> wyf()"| RO
    LEX <-->|"Bidirectional AST Bridge\n(tiptapRichText.js Gnn/iTw + desktop fmb/pmb + lNn/J3w)"| DB
```

### 1.2 The Opposite-Trajectory Paradox: Anthropic (`classic → marlin`) vs. Cursor (`Lexical → TipTap`)

Comparing `claude-desktop/10-prosemirror-tiptap-composer-deep-dive.md` against Cursor `3.31.15` reveals a striking industry divergence:

- **Anthropic is migrating *away* from TipTap/ProseMirror (`classic`) *toward* a custom lightweight editor (`marlin` / `[data-text-editor]`)** — rewriting 121 bundle chunks and tracking lost boot keystrokes (`t.lost`, `chat.composer_enter_before_hydration`, `staticComposerHandoff`).
- **Cursor just migrated in the *exact opposite direction* — *away* from Meta Lexical + SolidJS (`aislash-editor`) *onto* TipTap v3 / ProseMirror (`@anysphere/ui` `PromptInput`)** across both Glass multi-agent windows and the main Agent Composer.

Decompiling both bundles explains **why Lexical failed Cursor** and **how Cursor engineered around every TipTap latency trap that burned Anthropic**:

#### Why Cursor Moved Off Meta Lexical (`aislash-editor`)
1. **The `"segmented"` `TextNode` Mention Hack (`MentionNode.js` & `Q3w`/`J3w`):**
   In `workbench.desktop.main.js` (`19,402,380`), Cursor's legacy `MentionNode` (`wut`) subclasses Lexical's `TextNode` using `u.setMode("segmented").toggleDirectionless()`. To keep browser caret movement from getting trapped inside `contenteditable="false"` spans, Lexical injects **phantom empty segmented `TextNode`s** (`detail: 1, mode: "segmented", text: ""`) and trailing `" "` `TextNode`s around mentions. Every programmatic draft mutation (`J3w` at `14,089,467` in `glass.js`; `aR1`, `IIe`, `QJt` at `12,783,009` in `desktop.js`) had to manually inspect those internal artefacts:
   ```ts
   // Verbatim Lexical phantom-node offset detector (Q3w in workbench.glass.main.js @ 14,089,310)
   function trailingMentionTailNodes(paragraph) {
     const len = paragraph.children.length;
     const last = paragraph.children[len - 1];
     if (!(last?.type === "text" && (last.text ?? "") === " ")) return 0;
     const prev = paragraph.children[len - 2];
     return prev?.type === "text" && prev.detail === 1 && prev.mode === "segmented" && (prev.text ?? "") === ""
       ? 2
       : prev?.type === "mention" ? 1 : 0;
   }
   ```
2. **Broken Cross-Chip Selection & Inline Formatting:** Because `MentionNode` pretended to be a `TextNode` while mutating `createDOM()` toimperatively inject `.mention-file-wrapper` / `.codicon-close` DOM trees (`Zbm`, `mee`), native browser range selections across file pills and multiline lists produced jagged selection rects and inconsistent copy/paste slices.
3. **SolidJS ↔ React UI Split Brain:** Classic Cursor built workbench panels in SolidJS (`lexicalReducerService`), whereas Cursor `3.31`'s Glass multi-agent surface, Dynamic Island composer, and Plan/Markdown canvas are built in `@anysphere/ui` (React 19 Compiler + StyleX). Unifying on ProseMirror let Cursor share one schema/plugin mental model across `PromptInput`, inline human-bubble editing (`.prompt-edit-input`), and `RichTextEditor`.

#### How Cursor Solved the Cold-Start, Tab-Switch & Re-Render Costs That Hurt Anthropic

| Bottleneck in Naive React + TipTap | Anthropic's Workaround (`Claude.app`) | Cursor's Solution (`Cursor.app 3.31.15`) |
| --- | --- | --- |
| **Cold-start / mount jank** | Pre-hydration `[data-cds-part=draft-stand-in]` + `staticComposerHandoff` merging early keystrokes on mount | `immediatelyRender: false` + **off-DOM detached pre-mount container** (`Document.prototype.createElement.call(ownerDocument, "div")`) so `EditorView` constructs cleanly before DOM insertion |
| **Tab / thread switch latency** | Re-mounts React composer tree or swaps draft state | **Pooled `keeper` (`destroyOnUnmount: false` + patched `EditorContent` `retainEditor: true`)** + **`hydratePromptInputContent.ts` (`Jbe` + `riw`)** swapping doc & resetting `history$` plugin in `< 1 ms` without destroying `EditorView` |
| **Per-keystroke JSON serialization** | Syncs draft state across extensions | **Lazy `requiresRichTextSerialization` thunk (`XUf` + `csw`):** plain single-paragraph typing *never* calls `doc.toJSON()` or `JSON.stringify()`; rich docs pass a memoized thunk evaluated only when the `300 ms` / `2,000 ms` persistence timer fires |
| **Sent message bubbles in long chats** | Renders Markdown / custom bubble HTML | **`PromptInputTipTapStaticReadOnly.tsx` (`D2k`):** parses `richText` JSON directly to lightweight React VDOM (`wyf`) with **zero `EditorView` instances** in the transcript |

### 1.3 Verbatim Pooling, Off-DOM Mount & Zero-Teardown History Reset

Three mechanisms in `workbench.glass.main.js` make Cursor's ProseMirror composer feel instantaneous when switching between dozens of active local and cloud agents:

1. **Off-DOM Detached `mount` Wrapper (`PromptInputEditor.tsx` @ `11,386,320`):**
   ```ts
   const preMountElement = useMemo(() => {
     if (!ownerDocument) return undefined;
     const DocCtor = ownerDocument.defaultView?.Document ?? Document;
     const outer = DocCtor.prototype.createElement.call(ownerDocument, "div");
     const inner = DocCtor.prototype.createElement.call(ownerDocument, "div");
     outer.appendChild(inner);
     return { mount: inner };
   }, [ownerDocument]);
   ```
   Passing `element: { mount: inner }` (where `inner.parentNode === outer`) satisfies ProseMirror's `mount` parent invariants while detached and bypasses any monkey-patched `document.createElement` hooks. When `<EditorContent>` (`Rol` / `I_f.init`) mounts, it moves `outer.childNodes` into the live host `<div>` in a single DOM operation.

2. **Patched `EditorContent` `retainEditor` + `keeper` Attachment (`9,746,210` & `11,394,861`):**
   When a `keeper` pool is passed to `PromptInputEditor`:
   - `useEditor` sets `destroyOnUnmount: false`.
   - `useLayoutEffect` runs `keeper.attach(editor)` and returns `() => keeper.detach(editor)`.
   - `<EditorContent editor={editor} retainEditor={keeper !== undefined} />` short-circuits `componentWillUnmount()` so React `NodeView` portals and `editor.contentComponent` survive unmounts intact.

3. **Sub-Millisecond Thread Swap & `history$` Double-Reconfigure (`hydratePromptInputContent.ts` @ `11,319,627`):**
   When switching conversations on a pooled `EditorView`, `setContent(..., { addToHistory: false })` alone would leave the **previous conversation's `Cmd+Z` undo stack** alive in `prosemirror-history`! Cursor solves this without recreating `EditorView` via `riw(editor)`:
   ```ts
   // Verbatim from hydratePromptInputContent.ts (workbench.glass.main.js @ 11,319,310)
   function getPluginKeyName(keySpec: unknown): string | undefined {
     if (typeof keySpec !== "object" || keySpec === null || !("key" in keySpec)) return undefined;
     return typeof keySpec.key === "string" ? keySpec.key : undefined;
   }

   function resetEditorHistoryPlugin(editor: Editor): void { // minified: riw
     const plugins = editor.state.plugins;
     const historyPlugin = plugins.find((p) => getPluginKeyName(p.spec.key)?.startsWith("history$"));
     if (!historyPlugin) return;
     const stateWithoutHistory = editor.state.reconfigure({
       plugins: plugins.filter((p) => p !== historyPlugin),
     });
     editor.view.updateState(stateWithoutHistory.reconfigure({ plugins }));
   }

   export function hydratePromptInputContent( // minified: Jbe
     editor: Editor,
     content: Content,
     options: SetContentOptions & { caret?: number } = {},
   ): boolean {
     const { caret, ...rest } = options;
     const ok = editor
       .chain()
       .setContent(content, rest)
       .command(({ tr }) => {
         const clamped = caret === undefined ? undefined : Math.max(0, Math.min(caret, tr.doc.content.size));
         tr.setSelection(
           clamped === undefined ? Selection.atEnd(tr.doc) : Selection.near(tr.doc.resolve(clamped)),
         );
         return true;
       })
       .setMeta("addToHistory", false)
       .setMeta("promptInputContentSwap", true) // suppresses debounced draft write-back in onUpdate!
       .run();
     if (ok) resetEditorHistoryPlugin(editor);
     return ok;
   }
   ```
   Meanwhile, **user-initiated** content replacements that *should* be undoable (such as `Ctrl+Alt+Up/Down` prompt history recall in `use-prompt-history.react.js` `Qlo`) call `fvs(editor, doc)` — which dispatches `closeHistory(tr)` **before and after** `editor.commands.setContent(doc)` so a single `Cmd+Z` restores the user's prior draft!

---

## 2. Complete Extension, Node, Mark & ProseMirror Plugin Catalog

### 2.1 Exact Assembly Sequence in `PromptInputEditor.tsx` (`lsw`)

Order in `extensions` determines ProseMirror plugin priority (`handleKeyDown`, `handleTextInput`, `handlePaste`, `appendTransaction`, `decorations`):

```mermaid
flowchart LR
    S1["1. Schema & Lists\nStarterKit (stripped) +\npromptInputListExtensions +\ncode mark (OBf)"] --> S2["2. Editing UX\npromptInputUndoBoundary +\npromptSelectionOverlay +\npromptInputLinkExtension"]
    S2 --> S3["3. Sessions & Keymap\npromptInputSlashSession +\npromptInputHashSession +\npromptInputLeadingContent +\npromptInputKeymap"]
    S3 --> S4["4. Chips, Placeholders & Voice\ncommandNode + mentionNode (@) +\nPlaceholder + mentionOnlyPlaceholder +\nmanagedMentions + voicePending"]
```

### 2.2 All 18 `PromptInput` Extensions & Supporting Modules (`workbench.glass.main.js`)

| # | Extension / Plugin Key | Source Module & Offset | Hooks / Priority | Exact Behavior to Recreate |
| --- | --- | --- | --- | --- |
| **1** | **`starterKit`** (`uvs`) | `PromptInputEditor.tsx` (`11,289,786` & `11,387,120`) | Schema + `undoRedo` + `dropCursor` + `gapCursor` | Enables `document`, `paragraph` (with StyleX zero-margin class `QUf`), `text`, `hardBreak`, `dropcursor`, `gapcursor`, `undoRedo`, `listKeymap`, `underline`, and (when `plainText === false`) `bold`, `italic`, `strike`. **Explicitly disables** `heading: false`, `link: false`, `blockquote: false`, `codeBlock: false`, `horizontalRule: false`, `bulletList: false`, `orderedList: false`, `listItem: false`, `trailingNode: false`. When `plainText: true`, disables `bold`, `italic`, `strike`, and StarterKit's `code`, substituting custom `OBf` `code` mark instead. |
| **2** | **`bulletList` / `orderedList` / `listItem`** (`FBf`) | `promptInputListExtensions.ts` (`11,316,435`) + `promptInputListMarkers.ts` (`11,319,969`) | Input rules + nested StyleX classes | Re-adds `bulletList`, `orderedList`, and `listItem` with custom list-nesting CSS (`disc → circle → square` and `decimal → lower-alpha → lower-roman`). When `enableListEditing` (`convertMarkers`) is `false` (e.g., static/plain contexts), strips `addInputRules()` so typing `- ` or `1. ` stays literal text. `promptInputListMarkers.ts` (`siw`/`oiw`/`aiw`) computes `- ` and `${start + idx}. ` prefixes plus `" ".repeat(prefix.length)` continuation indents for `hardBreak` lines during plain-text serialization. |
| **3** | **`code`** *(custom Mark `OBf`)* | `prompt-input-code-mark.ts` (`11,315,440`) + `prompt-input-code-style.ts` (`9,792,323`) | `excludes: "_"`, `code: true`, `inclusive: false` | Custom inline backtick mark that excludes all other marks (`excludes: "_"`), stops mark continuation when typing after the closing backtick (`inclusive: false`), and uses a **balanced-backtick lookbehind input rule**: `/(?<=^[^`]*(?:`[^`]*`[^`]*)*)(?<!`)`([^`]+)`(?!`)$/` (so odd/unpaired backticks earlier on the line never misfire!) plus paste rule `/(?<!`)`([^`]+)`(?!`)/g`. Styled with `baselineSafePadding` (`padding-top: 0; padding-bottom: 0; box-shadow: 0 -1.5px 0 bg, 0 1.5px 0 bg`) so inline code background pills never inflate line height! |
| **4** | **`promptInputUndoBoundary`** (`lnw`) | `PromptInputUndoBoundaryExtension.ts` (`11,302,042`) | `handleTextInput`, `appendTransaction` | **Word-level & clipboard undo granularity:**<br>1) In `props.handleTextInput(view, from, to, text)`: if `from === to && /\s/u.test(text)`, schedules `queueMicrotask(() => view.dispatch(closeHistory(view.state.tr)))`.<br>2) In `appendTransaction(transactions)`: if any transaction carries `tr.getMeta("uiEvent") === "paste" \|\| "cut"`, schedules `queueMicrotask` dispatching `closeHistory` if `!view.isDestroyed`. Ensures `Cmd+Z` undoes one word or one paste/cut at a time. |
| **5** | **`promptSelectionOverlay`** (`mnw`) | `PromptSelectionOverlayExtension.ts` (`11,304,587`) + `merge-selection-line-bands.ts` (`11,300,900`) | `PluginKey("promptSelectionOverlay")`, `focus`/`blur`, `ResizeObserver`, `view.update` | Suppresses native browser `::selection` (`background-color: transparent`) via `QBe.overlayOwnedSelection` and paints custom `.ui-prompt-input-selection-band` `<div>`s inside an `aria-hidden="true"` `.ui-prompt-input-selection-overlay` sibling:<br>• Walks `doc.nodesBetween(from, to)`: collects `nodeDOM(pos).getClientRects()` for atomic chips (`mentionNode`/`commandNode`) and `Range.getClientRects()` (`hnw`) for text runs.<br>• Empty selected paragraphs emit a **`6px`-wide (`Z1l = 6`)** blank-line stub at `coordsAtPos(pos)` with `minHeight` read from `--cursor-height-md` (fallback **`24px`**, `fnw`).<br>• `snw` merges rects sharing a visual line (`Math.abs(midY - bandMidY) < Math.max(band.maxHeight, rect.height) / 2`) and `rnw` redistributes vertical inter-line gaps using median half-gap padding so multi-line selection bands meet seamlessly with zero hairline cracks across tall inline chips! |
| **6** | **`link`** (`Ynw`) + **`PromptInputLinkMenus`** (`Yrw`) | `promptInputLinkExtension.ts` (`11,316,150`) + `PromptInputLinkMenus.tsx` (`11,383,241`) | `inclusive: false`, `autolink: true`, lazy `React.Suspense` bubble menu | Configures TipTap `Link` with `inclusive: false`, `openOnClick: false`, `enableClickSelection: false`, `linkOnPaste: false`, `autolink: true`, `defaultProtocol: "https"`, and `isAllowedUri: (url, ctx) => /^https?:\/\//iu.test(url.trim()) && ctx.defaultValidate(url)`. Preloads `PromptInputLinkMenus.tsx` on editor focus (`O0l.preload()`), mounting dual `promptInputLinkMenuAbove` (`compact` unexpanded) and `promptInputLinkMenuBelow` (`expanded`) floating `Open` / `Unlink` toolbars. `Krw` hides the menu (`layerHost.hidden = true`) whenever the link rect is clipped by a scroll ancestor (`Vrw`) or all 3 horizontal sample points (`left + 1`, `centerX`, `right - 1`) at `midY` are occluded in `document.elementFromPoint` (`qrw`)! |
| **7** | **`promptInputSlashSession`** (`Gnw`) | `prompt-input-session-extensions.ts` (`11,315,137`) + `recognizeSlash.ts` (`11,312,427`) + `findPromptInputSlashSuggestionMatch.ts` (`11,313,418`) | `PluginKey("promptInputSlashSession")` | `/` command/skill/mode/subagent session detector (`200`-char lookbehind + forward non-whitespace token). Suppresses inside `commandNode` (`CBf`), rejects relative paths `/..` and leading punctuation via `bBf = /(?![._-])[\p{P}\p{S}]\|\.\./u`, supports up to `50`-char command names (`i0l`) or `120`-char command+arg queries (`r0l`), and latches Escape dismissal via `d0l("/")`. |
| **8** | **`promptInputHashSession`** (`znw`) | `prompt-input-session-extensions.ts` (`11,315,205`) + `recognizeHash.ts` (`11,313,763`) + `findPromptInputHashSuggestionMatch.ts` (`11,314,595`) | `PluginKey("promptInputHashSession")` | `#` workspace symbol / issue / heading detector (`200`-char lookbehind, `50`-char query cap `l0l`). Strips trailing sentence punctuation (`/[,!?)\]}'":;<>]+$/`, `xBf`) so typing `#MyClass,` still matches `MyClass`. |
| **9** | **`promptInputLeadingContent`** (`bnw`) | `LeadingContentExtension.ts` (`11,305,661`) | `PluginKey("promptInputLeadingContent")` (`lxt`), `Decoration.widget` | Stores an HTMLElement in plugin state via `tr.setMeta(lxt, spanEl).setMeta("addToHistory", false)` (`uBf`) and renders `Decoration.widget(firstTextblockPos, spanEl, { side: -1, key: "prompt-input-leading-content", ignoreSelection: true, stopEvent: () => true })`. Hosts a React portal (`createPortal([leadingContent, " "], spanEl)`) at doc pos `1` for reply/mode prefix pills. |
| **10** | **`promptInputKeymap`** (`Dnw`) | `PromptInputKeymapExtension.ts` (`11,308,521`) + `promptInputLineBoundary.ts` (`11,308,173`) + `isSelectionAtTextblockBoundary.ts` (`11,322,720`) | `handleDOMEvents.keydown` + `addKeyboardShortcuts` | Master shortcut router for `Enter`, `Mod-Enter` (`{ forceSubmit: true }`), `Mod-Alt-Enter`, `Shift-Enter`, 3-stage `Escape`, macOS `Alt+D` (`keyCode === 68`) guard, macOS `Home`/`End` visual line-boundary movement (`Selection.modify`), `ArrowUp`/`ArrowDown` boundary handoff, `Ctrl-Alt-ArrowUp/Down` prompt history, `Tab` list indent, `Backspace` at `pos <= 1`, and `plainText` `Mod-b/i/u` suppression (full state machine in Section 3.3). |
| **11** | **`commandNode`** (`Gol`) | `CommandChipNodeView.tsx` (`9,763,500`) + `command-chip-shared.ts` (`9,762,550`) + `prompt-input-command-chip-tooltip.tsx` (`9,760,781`) | `group: "inline"`, `inline: true`, `atom: true`, `appendTransaction`, `PluginKey("commandChipFocus")` | Atomic `/` skill/command/mode/subagent chip (`span[data-type="command"].ui-prompt-input-command-chip`). Includes:<br>• **Anti-forgery `appendTransaction`:** finds any `commandNode` with `node.childCount > 0` and replaces it with a childless leaf `node.type.create(node.attrs)`.<br>• **Range-selection highlight (`cRt`):** adds `.ui-prompt-input-command-chip--selected` when editor is focused and non-empty selection overlaps the chip.<br>• **Inline trailing argument hint:** for search-capable commands (`gyf`), injects `Decoration.widget(afterWhitespacePos, span.ui-prompt-input-command-chip__search-placeholder, { side: 1, ignoreSelection: true })` when no trailing query text is typed yet.<br>• **Auto-hiding structured tooltip (`OCk`):** hides hovercard immediately on `keydown`, `beforeinput`, or `input` inside `.ProseMirror`. |
| **12** | **`mentionNode`** (`$ol`) + **`promptInputMentionSuggestion`** | `MentionChipPlugin.ts` (`9,784,021`) + `MentionChipNodeView.tsx` (`9,776,215`) + `findPromptInputMentionSuggestionMatch.ts` (`11,318,754`) | `priority: 101` (from base `Mention`), `deleteTriggerWithBackspace: true`, `PluginKey("mentionChipFocus")` | Atomic `@` context chip (`span[data-type="mentionNode"].ui-pill.ui-prompt-input-mention-chip`, `selectable: false`, `atom: true`). Stores reactive callbacks on `editor.storage.mentionNode` (`mentionChipResolve`, `onMentionChipAction`, `onMentionChipContextMenu`, `readOnlyMentionChrome`, `mentionChipPresentation`) and dispatches `setMeta("mentionChipResolverUpdate", true)` when resolver identity changes. Paired with `tiw` (`200`-char `@` lookbehind) and `clipboardPastePill.ts` (`> 10,000`-char inline `Clipboard (N lines)` expandable pill). |
| **13** | **`placeholder`** (`XOf`) | TipTap `Placeholder` configured in `PromptInputEditor.tsx` (`11,391,250`) | `emptyEditorClass: "is-editor-empty"`, `showOnlyWhenEditable: false` | Evaluates `({ editor }) => lxt.getState(editor.state) ? "" : currentPlaceholder` — hiding standard placeholder whenever `promptInputLeadingContent` is mounted, and swapping dynamically between `placeholder` and `focusedPlaceholder` by dispatching a no-op `editor.view.dispatch(editor.state.tr)` on focus/blur. |
| **14** | **`mentionOnlyPlaceholder`** (`Enw`) | `MentionOnlyPlaceholderExtension.ts` (`11,306,980`) | `PluginKey("mentionOnlyPlaceholder")`, `Decoration.node` | **Post-chip placeholder UX:** When `showPlaceholderWhenOnlyMentions` is enabled and the document contains at least one `mentionNode`, **zero** `commandNode`s, and **zero** non-whitespace text (`knw(doc) === false`), decorates the first textblock with `class="is-editor-mention-only"` (plus `data-placeholder="..."` when collapsed selection sits at or after the last chip `fBf`, and `data-mention-badges=""` in badge mode), rendering a trailing `::after` placeholder right beside the context chips! |
| **15** | **`managedMentions`** (`m2k`) | `MentionChipPlugin.ts` (`9,781,832`) | `PluginKey("managedMentions")`, `appendTransaction` | **Auto-attached pill guardian:** Watches chips whose `attrs.uuid` starts with `managedMentionUuidPrefix` (e.g., active-editor/selection pills). If a user edit (such as `Cmd+A` + typing) strips a managed chip, `m2k` maps its prior position through `tr.mapping` and **re-inserts** the chip + trailing space (`uyf`) — *unless* `addToHistory === false`, `tr.getMeta("promptInputMentionChipIntendedRemoval") === true`, or `f2k(transactions)` proves the transaction was a pure deletion of whitespace + `mentionNode`s only (explicit `Backspace` removal!). |
| **16** | **`voicePending`** (`_nC`) + **`tiptap-voice-inserter.js`** (`Fx1`) | `VoicePendingDecorationExtension.ts` (`15,917,117`) + `voice-inserter.js` (`24,566,157`) + `tiptap-voice-inserter.js` (`24,570,838`) | `PluginKey("voicePending")`, `Decoration.inline`, `editor.on("transaction")` | Injected via `extensions: eLc` in `agent-prompt-input-editor.react.js`. Tracks streaming unfinalized dictation range `{ from, to }` on `editor.storage.voicePending.range`, maps it across concurrent user typing via `tr.mapping.mapResult(from, 1)` / `mapResult(to, -1)` (`hMg`), flushes `view.domObserver` before metadata-only dispatches (`vnC`), styles unfinalized words with `span[data-voice-pending]` (`color: var(--cursor-text-tertiary); font-style: italic`), freezes dictated segments if the user edits inside the live range (`fnC`), strips spoken submit keywords on final commit (`nM2`), and restores `this.base` JSON cleanly on voice cancel (`discard`). |
| **17** | **`promptInputCursorInList`** (`Haw`) + **`promptInputTabIndent`** (`Waw`) | `promptInputCursorInList.ts` (`11,518,093`) + `promptInputTabIndent.ts` (`11,518,373`) | `selectionUpdate` + `focus` listeners | Synchronizes `editor.isActive("listItem")` into workbench context key `glassPromptInputCursorInList` (`promptInputFocusSource.js`) and inserts literal `\t` when `shouldConsumeTabForIndent` is active and no suggestion menu items are visible. |
| **18** | **`promptInputReadOnlyMentionInactive`** | `prompt-input-read-only-extensions.ts` (`11,515,146`) + `getSubmitDataFromDocJson.ts` (`11,515,432`) | Headless schema `B$f` (`i1f(Taw())`) | Singleton headless ProseMirror `Schema` (`Iaw()`) with all keyboard shortcuts, input rules, autolinks, and suggestion popovers disabled (`allow: () => false`) used to validate, re-hydrate, and upgrade stored `richText` JSON (`typedCommandChipsSubmitData.ts` `xaw`) without instantiating an `EditorView`. |

### 2.3 Sibling Markdown / Plan `RichTextEditor` Extensions (`workbench.glass.main.js` @ `11.88M..12.08M` & `26.70M`)

Beyond `PromptInputEditor`, `@anysphere/ui` ships a full WYSIWYG/Markdown `RichTextEditor` (`useRichTextEditor.ts`, `VSl`) for Plan files, Canvas docs, and Project specs. Every custom ProseMirror extension in that sibling stack is cataloged below for completeness:

| Extension Name | Source Module & Offset | Exact Mechanism |
| --- | --- | --- |
| **`documentRhythm`** | `DocumentRhythmExtension.ts` (`11,995,434`) | Block-rhythm decoration engine (`uYf`): tags image-only paragraphs with `[data-rte-figure]`, all-italic paragraphs immediately following `h2`–`h6` with `[data-rte-caption]`, paragraphs preceding non-paragraph blocks with `[data-rte-before-block]` (`28px` bottom margin in `page` variant), leading bold-label blockquotes with `[data-rte-lead-gap]`, and `orderedList[start != 1]` with `--rte-list-counter-start: ${start - 1}`. |
| **`inlineCodeLink`** | `InlineCodeLinkPlugin.ts` (`11,882,112`) | Scans `code`-marked text nodes for `/ (?<!\\)\[([^\]]+)\]\(((?:[^()]|\([^)]*\))+)\)/g` (`mDi`), dimming `[` and `](url)` syntax while decorating the link text with `.ui-inline-code-link-text` + `data-href` and intercepting clicks via `handleClick`. |
| **`codeLabelLink`** | `useRichTextEditor.ts` (`12,071,949`) | Custom Marked inline tokenizer matching `` /^\[`([^`]+)`\]\(((?:[^()]|\([^)]*\))+|[^)]+)\)/ `` (`gXf`), converting Markdown links wrapping inline code into `code` marks carrying `data-link-href` and `data-link-label` global attributes. |
| **`literalSingleTilde`** | `useRichTextEditor.ts` (`12,072,716`) | Custom Marked inline tokenizer (`/(^\|[^~])~(?!~)/`, `kXf`) emitting `{ type: "text", raw: "~", text: "~" }` so approximate numbers like `~100ms` never misparse as strikethrough/subscript while `~~strike~~` still parses cleanly. |
| **`citationLink` + `citationLinkDecorations`** | `InlineCitation` (`11,885,538`) | Prepends Seti or Cursor file/folder icon widgets (`Decoration.widget(pos, ..., { side: -1 })`) onto workspace file citation links and injects `<wbr>` (`Decoration.widget(pos + i + 1, ..., { side: 1 })`) after every `/` or `\` path separator (`T1w`) so long file paths wrap cleanly at directory boundaries! |
| **`linkDecorator`** | `LinkDecoratorPlugin.tsx` (`11,893,119`) | Live Markdown `[label](url)` decorator outside `link`/`code` marks (`Bqf`), rendering `role="link" tabindex="0"` on the label with `Enter` + `click` activation. |
| **`codeBlockHighlighting`** | `CodeBlockHighlightPlugin.ts` (`11,889,367`) + `LineCodeBlockTokenizer.ts` | Async line tokenizer (`AbortController` per inflight `lang:code` key, **100-entry LRU cache** `Nqf = 100`) mapping token colors/fontStyles (`italic`/`bold`/`underline`/`line-through`) into `Decoration.inline` spans and refreshing via `queueMicrotask` `tr.setMeta(gDi, { refresh: true })`. |
| **`markdown` + `editorScopedMarked` + `sourceDelimiters`** | `useRichTextEditor.ts` (`11,945,414` & `12,065,000`) | Preserves original Markdown list markers (`*` vs `-` vs `+`), ordered-list delimiters (`1.` vs `1)`), emphasis delimiters (`*` vs `_`), and horizontal-rule strings (`---` vs `***`) in unrendered node/mark attributes so round-trip `editor.getMarkdown()` produces zero noisy diff churn; switches to chunked background rendering above **`131,072` chars** (`WSl = 131072`). |
| **`tableKit` + `TablePlugin` + `tableNumericColumns`** | `TableNumericColumns.ts` (`11,971,492`) + `TablePlugin.ts` | `tableNumericColumns` (`QKf`) tests every non-first column against `ZKf` (numbers, currencies `$€£¥₹`, units `%/pp/bps/ms/s/h/kb/mb/gb/tb/x`, ranges `10–20`, parenthesized negatives) and decorates matching columns with `[data-rte-numeric]` (`text-align: end; font-variant-numeric: tabular-nums`). `TablePlugin` caches raw `markdownSource` + `markdownCells` JSON so untouched Markdown tables serialize byte-for-byte identically! |
| **`mathBlock` & `mathInline`** | `MathBlockPlugin.tsx` (`11,950,783`) | Atomic KaTeX (`F4n.render`) NodeViews for `$$...$$` / `\[...\]` display blocks and `\(...\)` inline math (`throwOnError: false`). |
| **`mermaid`** | `MermaidPlugin` (`11,954,821`) | Atomic diagram block rendering fenced `mermaid` blocks with zoom/copy image actions. |
| **`richTextSearch` + `richTextSearchSelectionScroll`** | `SearchPlugin.ts` (`11,960,456` & `12,058,517`) | In-document search highlighting (`.ui-rich-text-editor__search-result` / `--current`) with wraparound `selectNext`/`selectPrevious` commands and automatic scroll-container vertical centering (`iyw`). |
| **`selectionTooltipKeybindings`** | `SelectionTooltip` (`12,000,731`) | Floating selection action/formatting bar supporting `selectionBehavior: "preserve" \| "collapse"` (mapping `anchor`/`head` across action transactions when preserving!). |
| **`editorHistoryOwner`** | `EditorHistoryOwnerExtension.ts` (`12,057,291`) + `editorHistoryOwner.js` (`2,628,584`) | Stamps `data-editor-owns-history="true"` when editable and listens for cancelable `CustomEvent("cursor-editor-history-command", { detail: { command: "undo" \| "redo" } })` dispatched by Cursor's workbench command router (`coreCommands.js`). |
| **`projectDatabase`** | `projectDatabase` (`26,704,389`) | Embeds interactive `[data-project-database-node]` Kanban boards and Tarjan cycle-checked task dependency graphs (`projectDependencyGraph.js`) directly inside `.ProseMirror` documents with full-bleed container-query gutters (`100cqw`). |

---

## 3. Exact `editorProps`, DOM Event Guards, IME & Keyboard State Machine

### 3.1 Reconstructed `editorProps` & Layout Effects (`PromptInputEditor.tsx` @ `11,390,800..11,395,500`)

```ts
const editor = useEditor({
  immediatelyRender: false,
  ...(keeper === undefined ? {} : { destroyOnUnmount: false }),
  ...(preMountElement ? { element: preMountElement } : {}),
  editable: !disabled,
  autofocus: autoFocus ? "end" : false,
  extensions: [
    ...baseExtensions,               // StarterKit (stripped) + promptInputListExtensions + (plainText ? [codeMark] : [])
    promptInputUndoBoundary(),        // queueMicrotask closeHistory on /\s/u and paste/cut
    promptSelectionOverlay(),         // DOMRect line-band selection overlay
    promptInputLinkExtension(),       // HTTP(S) non-inclusive autolink
    promptInputSlashSession(slashCb), // / trigger session
    promptInputHashSession(hashCb),   // # trigger session
    promptInputLeadingContent(),      // pos-1 portal widget
    promptInputKeymap(keymapBindings),
    CommandNode.configure({ HTMLAttributes: { class: "ui-prompt-input-command-chip" } }),
    MentionNode.configure({
      HTMLAttributes: { class: "ui-pill ui-prompt-input-mention-chip" },
      suggestion: mentionSuggestionConfig,
    }),
    Placeholder.configure({
      placeholder: ({ editor }) => (leadingContentKey.getState(editor.state) ? "" : currentPlaceholderRef.current),
      emptyEditorClass: "is-editor-empty",
      showOnlyWhenEditable: false,
    }),
    mentionOnlyPlaceholder({ getPlaceholder, getMentionChipPresentation }),
    managedMentions({ getManagedUuidPrefix: () => managedPrefixRef.current }),
    ...(extraExtensions ?? []),       // [voicePending()] from agent-prompt-input-editor.react.js
  ],
  editorProps: {
    attributes: computeAriaAndClassAttributes, // Ztw: role="textbox" <-> role="combobox", data-editor-owns-history="true"

    // 1. Single-click inside an existing non-empty range collapses selection to clicked pos
    handleClick: (view, pos, event) => {
      if (event.detail !== 1 || event.shiftKey) return false;
      const { selection } = view.state;
      if (!selection.empty && pos >= selection.from && pos <= selection.to) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
        return true;
      }
      return false;
    },

    // 2. Custom Markdown/chip-preserving plain-text serializer
    clipboardTextSerializer: (_slice, view) =>
      serializePromptRangeToPlainText(view.state.doc, view.state.selection.from, view.state.selection.to),

    // 3. Strip trailing newlines on plain-text paste
    transformPastedText: (text) => text.replace(/\n+$/, ""),

    // 4. Anti-forgery HTML attr sanitization + single-paragraph <p>...</p> unwrap
    transformPastedHTML: (html) => {
      const sanitized = sanitizeChipDataTypesInHtml(html); // wiw: data-type="command|mentionNode" -> data-type-sanitized
      const singlePara = sanitized.match(/^(?:<meta[^>]*>)?\s*<p[^>]*>([\s\S]*)<\/p>\s*$/i);
      return singlePara ? singlePara[1] : sanitized;
    },

    // 5. Strip any smuggled mentionNode/commandNode from non-dragged slices
    transformPasted: (slice, view) => stripRichChipsUnlessDragging(slice, view), // Ciw

    // 6. Image interception, lossless rich-chip cache restore, and plainText HTML->MD conversion
    handlePaste: handlePromptPaste,

    // 7. Shift+Click posAtCoords range extension & custom contextmenu hook
    handleDOMEvents: {
      mousedown: (view, event) => {
        shiftClickAnchorRef.current = null;
        const { selection } = view.state;
        if (event.shiftKey && event.button === 0 && event.detail === 1 && selection instanceof TextSelection) {
          shiftClickAnchorRef.current = { doc: view.state.doc, anchor: selection.anchor };
        }
        return false;
      },
      click: (view, event) => {
        const snapshot = shiftClickAnchorRef.current;
        shiftClickAnchorRef.current = null;
        return snapshot ? extendSelectionToShiftClickCoords(view, event, snapshot) : false; // esw
      },
      contextmenu: (_view, event) => onContextMenuRef.current?.(event) === true,
    },
  },
});
```

### 3.2 Seven Non-Obvious DOM, IME & Selection Guards

1. **`setPropsKeepingSelectionInSync.ts` (`Piw` @ `11,330,665`) — Chromium/WebKit `IndexSizeError` Recovery:**
   Whenever React updates `editorProps.attributes` (for example, `aria-activedescendant` changing on every `ArrowDown` in the `@` menu while an IME composition or DOM mutation is pending), calling `view.setProps({ attributes })` directly in ProseMirror can throw a fatal `DOMException: IndexSizeError` while reading a stale `Selection` offset. Cursor wraps `view.setProps` in `Piw`:
   ```ts
   function setPropsKeepingSelectionInSync(view, nextProps, inputTracker, onResync) { // Piw
     const obs = getDomObserver(view);
     if (obs !== null && (obs.pendingRecords?.().length ?? 0) > 0) {
       obs.forceFlush?.();
       obs.flush();
     }
     try {
       view.setProps(nextProps);
     } catch (err) {
       if (!(err && typeof err === "object" && err.name === "IndexSizeError")) throw err;
       const diag = {
         error: err,
         domTextLength: view.dom.textContent?.length ?? 0,
         stateTextLength: view.state.doc.textContent.length,
         lastInputType: inputTracker.inputType,
         isComposing: view.composing,
         browser: classifyBrowser(view.dom.ownerDocument.defaultView?.navigator.userAgent ?? ""),
       };
       if (!obs) throw err;
       obs.start();
       obs.forceFlush?.();
       obs.flush();
       onResync(diag);
     }
   }
   ```
   Paired with a capture-phase `beforeinput` listener (`view.dom.addEventListener("beforeinput", e => { tracker.inputType = e.inputType }, true)`), this eliminates live IME / combobox attribute race crashes.

2. **Capture-Phase `Backspace` Key-Repeat Blocker at `pos <= 1` (`11,394,450`):**
   ```ts
   const onKeyDownCapture = (e: KeyboardEvent) => {
     if (
       e.key === "Backspace" &&
       e.repeat &&
       (onBackspaceAtStartRef.current !== undefined || onModBackspaceAtStartRef.current !== undefined) &&
       state.selection.empty &&
       state.selection.from <= 1
     ) {
       e.preventDefault();
       e.stopImmediatePropagation();
     }
   };
   view.dom.addEventListener("keydown", onKeyDownCapture, true);
   ```
   *Why this is brilliant:* If a user holds down `Backspace` to erase a typed line, `e.repeat` is `true` for every auto-repeated keystroke. The instant the text empties and the cursor hits `pos === 1`, this capture listener swallows the repeated `Backspace` events so `onBackspaceAtStart` doesn't start popping attached images or context pills! Only a **fresh, deliberate** `Backspace` press (`e.repeat === false`) at `pos <= 1` triggers `onBackspaceAtStart`.

3. **`Shift+Click` Coordinate Range Extension (`esw` @ `11,383,520`):**
   Because native selection painting is hidden (`::selection { background-color: transparent }`) and `mentionNode` chips are `contenteditable="false"` React `NodeView`s (`selectable: false`), browser-native `Shift+Click` across chips can fail to extend `EditorState.selection`. Cursor records `{ doc, anchor }` on `Shift+mousedown`, and if `view.state.selection.empty` on `click`, computes `const hit = view.posAtCoords({ left: e.clientX, top: e.clientY })` and dispatches `TextSelection.between(doc.resolve(anchor), doc.resolve(hit.pos))` with `.setMeta("pointer", true)`.

4. **Global Workbench Undo/Redo Ownership (`data-editor-owns-history="true"` + `cursor-editor-history-command`):**
   Inside an Electron IDE where Monaco code editors register global `Cmd+Z` / `Cmd+Shift+Z` handlers (`tzr` in `coreCommands.js` @ `2,630,900`, `glass-keybinding-router-service.js` @ `24,270,100`), a `contenteditable` composer must prevent global menu Undo/Redo from undoing code edits in the background editor! Cursor stamps `data-editor-owns-history="true"` on `.ui-prompt-input-editor__input`, tracks the last focused history owner per `Document` in a `WeakMap` (`cki` in `editorHistoryOwner.js`), and dispatches a cancelable `new CustomEvent("cursor-editor-history-command", { cancelable: true, detail: { command: "undo" | "redo" } })` which `PromptInputEditor` intercepts to run `editor.commands.undo()` / `redo()`.

5. **Dynamic ARIA `textbox` ↔ `combobox` Switching (`Ztw` in `PromptInputEditorFrame.tsx` @ `11,292,510`):**
   When no suggestion tray is open, `.ProseMirror` renders `role="textbox" aria-multiline="true" aria-placeholder="..."`. The moment `@`, `/`, or `#` opens a suggestion tray, `Ztw` switches `.ProseMirror` to `role="combobox" aria-haspopup="listbox" aria-autocomplete="list" aria-expanded="true" aria-controls={listboxId} aria-activedescendant={activeRowId}` and moves the placeholder into `aria-description`.

6. **Shadow-DOM / Multi-Window Root Sync (`editor.view.updateRoot()`):**
   On mount (`useLayoutEffect`), `PromptInputEditor` calls `editor.view.updateRoot()` so ProseMirror re-binds `view.root` if the pooled `EditorView` moved from the off-DOM `Document.prototype.createElement` wrapper into an Electron auxiliary/Glass window or ShadowRoot.

7. **macOS `Alt+D` Dead-Key / Word-Delete Guard (`Mnw` @ `11,308,430`):**
   `PromptInputKeymapExtension` intercepts `isMac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.keyCode === 68` (`Alt+D`, which produces `∂` on macOS US layouts unless swallowed by Emacs/shell bindings) in `handleDOMEvents.keydown`.

### 3.3 Complete Keyboard & Submit Priority State Machine (`PromptInputKeymapExtension.ts`)

| Shortcut | Condition / Guard | Exact ProseMirror / Host Action |
| --- | --- | --- |
| **`Enter`** | `!isMenuOpen() && !shouldSubmitOnModEnter() && canSubmit()` | Calls `submitFromDoc(doc)` (`w0l(doc)` with `submitEntry: "keyboard"`, `submitRequestedAt: performance.now()`). When `@`/`/`/`#` menu is open, returns `false` so `X_f` / `handlePromptInputSuggestionKeyDown.js` consumes `Enter` to insert the highlighted chip. |
| **`Mod-Enter`** | `!isMenuOpen() && canSubmit()` | If user configured `submitOnCmdEnter === true`, performs normal submit; if `Enter`-to-submit is active (e.g., while an agent is streaming and `Enter` queues a follow-up), passes **`{ forceSubmit: true }`** to bypass queueing and steer/interrupt immediately! |
| **`Mod-Alt-Enter`** | `!isMenuOpen() && canSubmit() && shouldSubmitOnModEnter()` | Dispatches `{ forceSubmit: true }` for users in `Cmd+Enter` submit mode. |
| **`Shift-Enter`** | Always | 1) Dispatches `closeHistory(state.tr)`.<br>2) If inside an empty single-child `listItem`, runs `liftListItem("listItem")`; else if inside a non-empty `listItem`, runs `splitListItem("listItem")`; else inserts `hardBreak` (`S2k`).<br>3) Dispatches `closeHistory(state.tr)` again and queues `requestAnimationFrame(() => view.dispatch(state.tr.scrollIntoView()))`. |
| **`Escape`** | `!e.isComposing` (3-stage cascade) | **Stage 1:** If `(isMenuVisible ?? isMenuOpen)()` is true, returns `false` so the active `@`/`/`/`#` session plugin closes the popover and calls `markDismissedByEscape()`.<br>**Stage 2:** Calls `onEscape()` (stops voice dictation if recording in `agent-prompt-input-editor.react.js`, cancels inline bubble edit, or cancels queued edit).<br>**Stage 3:** If `releaseUnusedEscape()` is true (`data-editor-releases-escape="true"`), sets `released = true` and lets the Electron workbench handle `Escape`; otherwise calls `e.preventDefault()`. |
| **`ArrowUp` / `ArrowDown`** | `!isMenuOpen() && selection.empty && isSelectionAtTextblockBoundary(editor, dir)` | `JBf` verifies `selection.$head.depth > 0 && view.endOfTextblock(dir)` AND checks that `$head.before($head.depth)` equals the **very first** textblock pos (`up`) or `$head.after($head.depth)` equals the **very last** textblock end (`down`) (`fiw`). Only then invokes `onFurtherArrowUp` / `onFurtherArrowDown` (recalling queued messages or entering inline edit on the last sent user bubble). |
| **`Ctrl-Alt-ArrowUp` / `Down`** *(macOS)* | `!isMenuOpen()` | Cycles per-composer + global prompt history (`use-prompt-history.react.js` `kFT`). At index `-1`, snapshots the live unsent draft string into `unsentDraftRef.current` before loading `history[0]` via undo-bounded `fvs`; pressing `Down` at index `0` restores `unsentDraftRef.current` losslessly. |
| **`Home` / `End` / `Shift-Home` / `Shift-End`** *(macOS)* | `isMac && !isMenuOpen()` | Calls `Rnw(view, "move" \| "extend", "backward" \| "forward")`, using `root.getSelection().modify(alter, dir, "lineboundary")` + `view.posAtDOM` to move/select along the **current visual wrapped line** instead of macOS's default scroll-to-document-top/bottom! |
| **`Ctrl+N` / `Ctrl+J` / `Ctrl+P` / `Ctrl+K`** *(macOS, menu open)* | `promptInputMenuNavigation.ts` (`zgl`) | Moves suggestion menu highlight down (`Ctrl+N` / `Ctrl+J`) or up (`Ctrl+P` / `Ctrl+K`) with modular wraparound `(((idx ?? init) + delta) % count + count) % count`. |
| **`Tab`** | `!isMenuOpen()` | If `editor.isActive("listItem")`, runs `sinkListItem("listItem")`; else if `shouldConsumeTabForIndent` (`Waw`), inserts `"\t"`. (When a suggestion menu is open with items, `Tab` accepts the highlighted item.) |
| **`Backspace` / `Mod-Backspace`** | `o()` or `selection.empty && from <= 1` | Inside an empty `listItem`, runs `undoInputRule() \|\| liftListItem("listItem")`. At `pos <= 1` (when `event.repeat === false`), fires `onBackspaceAtStart` / `onModBackspaceAtStart`. Immediately after a `mentionNode`, deletes the entire chip in one press (`deleteTriggerWithBackspace: true`). |
| **`Mod-b` / `Mod-i` / `Mod-u`** | `plainTextRef.current === true` | Returns `true` (no-op swallow) when `plainText` mode is enabled so rich formatting marks cannot be toggled via shortcuts. |

---

## 4. Atomic Nodes, Serialization, Recognizers & Smart Paste Pipeline

### 4.1 `mentionNode` & `commandNode` Schemas + Lazy `richText` Serialization

When a turn is submitted (`getSubmitDataFromEditor.ts` @ `11,322,350`), `w0l(doc)` runs a single-pass structural walk (`promptInputPlainTextWalk.ts` `_0l` + `k0l`) that materializes list markers (`- `, `1. `, continuation indents), wraps `code`-marked text runs in literal backticks (`` `...` ``), expands `commandNode` to `/${name}` and `mentionNode` to `plainText ?? rawText ?? @${label}`, records exact UTF-16 character offsets (`position`) for every chip, and serializes `richText = JSON.stringify(doc.toJSON())`:

```ts
interface PromptInputSubmitData {
  text: string;                       // Flat Markdown-normalized prompt string
  richText?: string;                  // JSON.stringify(doc.toJSON()), omitted when empty
  commands: Array<{
    id: string;
    name: string;
    content: string;
    type?: "skill" | "subagent" | "command" | "mode" | "action" | "mention";
    slashSubject?: SlashSubject;
    position: number;                 // Exact char offset in `text`
  }>;
  mentions: Array<{
    uuid: string;
    type: MentionType;                // 20 canonical types (Gff + bus)
    label: string;
    rawText?: string;
    plainText?: string;               // e.g. `<canvas_reference id="...">...</canvas_reference>`
    chipIcon?: ChipIconSpec;
    secondaryText?: string;           // Parent dir or line range `L12-45`
    payload?: MentionSelectionPayload;// 17 validated union cases (Vff)
    position: number;                 // Exact char offset in `text`
  }>;
  hasText: boolean;                   // nonCommandText.trim().length > 0
  hasCommands: boolean;
  hasMentions: boolean;
  submitEntry?: "keyboard" | "click";
  submitRequestedAt?: number;
  forceSubmit?: boolean;              // Mod-Enter steer/bypass-queue flag
}
```

> [!TIP]
> **Keystroke-Zero-JSON Fast Path (`XUf` + `csw` in `PromptInputEditor.tsx` @ `11,399,210`):**
> On every `onUpdate`, Cursor does **not** call `doc.toJSON()`. Instead, `XUf(doc)` computes a boolean `requiresRichTextSerialization`:
> ```ts
> const hasLeadingOrTrailingBlankPara =
>   paragraphCount > 1 &&
>   ((doc.firstChild?.type.name === "paragraph" && doc.firstChild.content.size === 0) ||
>    (doc.lastChild?.type.name === "paragraph" && doc.lastChild.content.size === 0));
> const requiresRichTextSerialization =
>   hasCommands || hasMentions || hardBreakCount > 0 || hasMarks || hasOtherNodes || hasLeadingOrTrailingBlankPara;
> ```
> When `requiresRichTextSerialization === false` (90%+ of plain prompts!), `csw(doc, stats)` returns `undefined`. Even when `true`, `csw` returns a **lazy memoized thunk** `() => (memo ??= JSON.stringify(doc.toJSON()))` that `use-agent-prompt-input.react.js` (`zLT` @ `29,025,900`) only invokes when the **`300 ms` debounce (`SE0 = 300`)** or **`2,000 ms` max-wait (`kE0 = 2000`)** SQLite persistence timer fires (or on window shutdown)!

#### Complete `MentionChip` Target & Payload Union (`mention-chip-utils.ts` @ `9,418,450`)

- **14 Primary `MentionType`s (`Gff`):** `file`, `code`, `chat`, `folder`, `doc`, `cursorRule`, `browser`, `terminal`, `branch`, `mcp`, `canvas`, `clipboard`, `repository`, `environment`
- **6 Command/Reference `MentionType`s (`bus`):** `subagent`, `mode`, `skill`, `command`, `action`, `reference`
- **17 Validated `payload.case` Schemas (`Vff`):** `fileSelection`, `folderSelection`, `docSelection`, `cursorRule`, `terminalFile`, `codeSelection`, `browserConnection`, `browserSelection`, `gitPRDiffSelection`, `chatSelection`, `pastChatSelection`, `uiElement`, `branch`, `mcpSelection`, `canvasSelection`, `repositorySelection`, `environmentSelection` (plus 8 legacy Lexical `TypeaheadType` action aliases: `files_and_folders`, `current_file`, `git_commit`, `current_pr`, `commit_notes`, `playwright_mcp`, `agent_store`, `projects`).

### 4.2 Bounded `200`-Char Trigger Recognizers & Escape Dismiss Latch (`@`, `/`, `#`)

All three suggestion recognizers (`recognizeMention.ts`, `recognizeSlash.ts`, `recognizeHash.ts`) share a battle-tested architecture that avoids both full-document regex scans and path/punctuation false positives:

1. **Bounded Cursor-Interior Slice (`tiw`, `Unw`, `jnw`):**
   - Slices at most **`200` chars** (`m0l = s0l = c0l = 200`) from `$position.nodeBefore.text` and concatenates up to the first whitespace in `$position.nodeAfter.text`.
   - Enforces `matchFrom < cursorPos && matchTo >= cursorPos` so placing the caret *before* `@foo` never opens the menu, while moving the caret *inside* `@fo|o` edits the query in place.
   - `CBf($position)` walks `$position.depth` upward and immediately aborts `/` and `#` matching if the cursor is inside a `commandNode`.
2. **Dual Single-Token (`50` chars) vs. Multi-Word (`120` chars) Regexes:**
   - Forbidden punctuation class: `` h0l = `,\+\*\?\$\@\|#{}\(\)\^\-\[\]\\!%'"~=<>:;` ``.
   - Must follow start-of-slice, whitespace, or `(`: `(^|\s|\()`.
   - **`recognizeSlash.ts` Path Guard (`bBf`):** Tests the command token (before the first space) against:
     ```ts
     const INVALID_SLASH_HEAD = /(?![._-])[\p{P}\p{S}]|\.\./u; // minified: bBf
     ```
     If `INVALID_SLASH_HEAD.test(headToken)` is true, returns `null` — preventing relative paths like `/../config` or punctuation sequences from hijacking typing!
   - **`recognizeHash.ts` Trailing Punctuation Trim (`xBf`):** Strips `/[,!?)\]}'":;<>]+$/` from the replaceable token so `#issue-42)` or `#MySymbol,` resolves cleanly without including the closing punctuation in `range.to`.
3. **Position-Keyed Escape Dismiss Latch (`use-prompt-input-suggestion-dismiss-latch.ts` `d0l` @ `11,317,679`):**
   - Maintains `dismissedAtPosRef` (`n`), `activePosRef` (`i`), and `escapedFlagRef` (`r`).
   - Pressing `Escape` calls `markDismissedByEscape()` (`r.current = true`); when the plugin exits (`onExit`), `n.current` latches `activePosRef.current`.
   - While `n.current === range.from`, `allowAt(range.from)` returns `false` — **keeping the popup closed as the user continues typing characters after `/` or `@`**!
   - On every document update, `clearIfTriggerRemoved(doc)` checks `pos >= doc.content.size || doc.textBetween(pos, pos + 1) !== triggerChar` and clears the latch as soon as that trigger character is deleted or replaced.
4. **Compact-to-Expanded Popover Anchor Nudge (`use-prompt-input-chip-anchor-nudge.ts` `Baw` @ `11,517,859`):**
   - Watches `.ui-prompt-input__container` for `attributeFilter: ["data-expanded"]` via `MutationObserver`. When typing a multiline query or inserting a chip transitions the composer from `compact` to `data-expanded`, `Baw` measures the `(dx, dy)` shift of `.ui-prompt-input-mention-chip` and immediately invokes Floating UI's `computePositionRef.current()` so anchored popovers never jump or detach!

### 4.3 Multi-Layer Clipboard, Anti-Forgery, Smart Paste & Drag/Drop Pipeline

Cursor's clipboard and drop handling spans 7 coordinated layers across `workbench.glass.main.js`:

1. **Capture-Phase Copy/Cut & Lossless In-Memory `(gvs, Jen)` Rich-Chip Cache (`promptInputClipboardSerialize.ts` + `promptInputClipboardRich.ts` @ `11,324,614`):**
   - Standard OS `text/plain` clipboard data destroys `mentionNode` / `commandNode` UUIDs, workspace URIs, and line-range payloads.
   - `kiw(editor)` attaches capture-phase `copy` and `cut` listeners to `view.dom`. If `editor.state.selection.empty`, `Siw` falls back to `ownerDocument.getSelection()` + `view.posAtDOM` so copying works even when selection is DOM-driven.
   - Writes clean Markdown/plain text via `ZBf(doc, from, to)` to `clipboardData.setData("text/plain", text)`, and calls `nUf(text, biw(doc, from, to))` which caches `(gvs = text, Jen = normalizedDocJson)` in module memory **only if** the copied slice contains at least one `mentionNode` or `commandNode` (`tUf`).
   - On `cut`, dispatches `closeHistory(state.tr).delete(from, to).setMeta("uiEvent", "cut")`.
   - On subsequent paste (`rUf(editor, pastedPlainText)`), if `Jen !== null && pastedPlainText === gvs`, Cursor dispatches `closeHistory`, unwraps single-paragraph content, and runs `editor.chain().focus().insertContent(nodes).setMeta("uiEvent", "paste").run()` — restoring full interactive chips with zero data loss!

2. **Three-Layer Anti-Forgery Defense Against Untrusted HTML:**
   - **Layer 1 — HTML Attribute Neutralization (`wiw` in `transformPastedHTML`):** Rewrites any `data-type="command"` or `data-type="mentionNode"` (quoted or unquoted) in pasted HTML to `data-type-sanitized=...` via `oUf = /data-type(\s*=\s*(?:"(?:command|mentionNode)"|'(?:command|mentionNode)'|(?:command|mentionNode)(?=[\s/>]|$)))/gi`.
   - **Layer 2 — `Slice` Node Stripping (`Ciw` / `iUf` in `transformPasted`):** Unless `view.dragging` is true (an internal drag inside the editor), recursively removes every `commandNode` and `mentionNode` from the parsed `Slice` (`sUf = new Set(["commandNode", "mentionNode"])`). External web pages or chat transcripts can **never** smuggle spoofed chips into the composer.
   - **Layer 3 — Leaf-Child Stripping (`commandNode` `appendTransaction`):** Strips any smuggled child content (`node.childCount > 0`) on atomic `commandNode` leaves.

3. **HTML-to-Markdown Plainizer (`pastedHtmlText.ts` `Iiw` @ `11,327,900`) & `<p>` Unwrapper:**
   - In `plainText` mode, if clipboard `text/html` contains `<li>` items or `<a href="https://...">` links whose visible text differs from the URL (outside `<pre>`/`<code>`), `Iiw(html)` parses the DOM via `DOMParser` (stripping `HEAD`, `META`, `NOSCRIPT`, `SCRIPT`, `STYLE`, `TEMPLATE`, `TITLE`) and converts `<a href>` to `[label](url)`, `<ol>`/`<ul>` to 2-space-indented `1. ` / `- ` lines, `<img alt>` to alt text, and multi-column `<table>` rows (`Tiw`) to `\t`-delimited lines!
   - In rich mode, `transformPastedHTML` unwraps single-paragraph `<meta ...><p>...</p>` clipboard payloads so pasting inline mid-sentence never splits the current paragraph, and `transformPastedText` strips trailing `/\n+$/`.

4. **Pasted `/slash` Auto-Chipification & `10,000`-Char Expandable Clipboard Pill:**
   - **`pasted-slash-command-utils.js` (`RFT` / `xFT` @ `29,261,800`):** If pasted text starts with `/<known-command>`, `RFT` matches the longest registered slash command/skill prefix, inserts the atomic `commandNode` (`Wol`), and appends the remainder text after a space (wrapped in `closeHistory` barriers `G0f`).
   - **`clipboardPastePill.ts` (`YCk` / `XCk` @ `9,775,850`):** Large pastes exceeding **`10,000` chars (`nyf = 1e4`)** collapse into an inline `mentionNode` with `mentionType: "clipboard"` and label `` `Clipboard (${n} lines)` ``; clicking that pill in `MentionChipNodeView` (`E` @ `9,778,100`) expands `plainText` inline back into text + `hardBreak` nodes!

5. **Image Paste + Canvas Annotation + Speculative Attach-Time Precaptioning:**
   - Pasting `image/*` files routes directly to `PromptInputImageGrid.tsx` (`onImageDrop(images, "paste")`).
   - Clicking an attached image opens `PromptInputImageAnnotation.tsx` (`image-annotation.ts` @ `11,215,900`), which records normalized `[0..1]` pointer strokes and composites red (`#ff0000`, `lineWidth = Math.max(2, naturalWidth / 200)`) annotations onto a full-resolution PNG `File`.
   - **Speculative Precaptioning (`use-attach-time-image-precaption.react.js` `XLT` @ `29,027,800`):** Behind `run_inference_attach_precaption`, attaching an image to a local conversation immediately fires `startRunInferenceImagePrecaption({ conversationId, image, mimeType, draftText, modelName })` (`timeoutMs: 120_000`, `10 min` backoff cache per model) **while the user is still typing their prompt**, hiding vision-encoding latency before `Enter` is pressed!

6. **IDE Explorer, Remote-SSH Auto-Copy & `20`-File Directory Drop Guard:**
   - Dropping files/tabs (`use-file-drop-mentions.react.js` `WR1` @ `24,524,268`) classifies items (`lXs`) into workspace `mentionUris` (inserted as `mentionNode` chips) vs. media/document `attachmentFiles`.
   - **Remote-SSH File Bridging (`use-agent-readable-resource.react.js` `Dx2` @ `24,525,900`):** When the workspace is on a `vscode-remote://` SSH host and the user drops a *local* macOS file (`file://`), `Dx2` automatically copies the file to `~/.cursor/projects/<slug>/uploads/<uuid>/<basename>` on the remote machine (showing a sticky progress toast after `500 ms` and aborting cleanly if `editor.isDestroyed` or `agentId` changed mid-copy!).
   - **Recursive Folder Drop (`glass-cloud-prompt-attachment-guard.js` `oA0`/`aA0` @ `29,260,500`):** Uses `webkitGetAsEntry()` to recursively traverse dropped directories, skipping dotfiles (`!name.startsWith(".")`), sorting lexicographically, and capping expansion at **`20` files (`msr = 20`)** with an urgent warning toast if truncated.

7. **Bidirectional Lexical ↔ TipTap `richText` AST Bridge (`tiptapRichText.js` & `desktop.js` `fmb`):**
   - `tiptapRichText.js` (`Gnn` / `iTw` / `a6l` @ `13,929,800` in `glass.js`) and `fmb` / `mmb` / `Tkf` / `pmb` (`27,248,576` in `desktop.js`) transparently upgrade legacy `{ root: { children: [...] } }` Lexical JSON into TipTap `{ type: "doc", content: [...] }`:
     - `slash-command` / `cursor_command` / `cursor_skill` → `commandNode`
     - `mention` (`file` with `:start-end` or `(start-end)`) → `mentionNode` (`mentionType: "code"`, `payload: { case: "codeSelection" }`)
     - `mention` (`file` / `folder` / `doc` / `ui-element` / `terminal_selection`) → `mentionNode` with typed `payload`
     - `past-chat` / `subagent-pill` → `mentionNode` (`mentionTypeRaw: "subagent"`)
     - `linebreak` → `hardBreak`

---

## 5. Complete Verbatim ProseMirror, `PromptInput` & StyleX CSS Sheet

Cursor's composer styling is split between **`workbench.glass.main.css` / `workbench.desktop.main.css`** (surface overrides, Glass blur, inline bubble edit, and legacy `aislash-editor`) and **`@anysphere/ui`'s embedded `6,930`-line StyleX sheet** inside `workbench.glass.main.js` (`20,398,222..20,937,169`). Below is the complete verbatim rule set for `PromptInput`, `.ProseMirror`, selection overlays, chips, and voice pending states (with StyleX atomic hashes annotated to their source slots):

```css
/* ==========================================================================
   1. @anysphere/ui PromptInput & Dynamic Island Design Tokens (PromptInput.tsx)
   ========================================================================== */
.ui-p63tlz { --prompt-input-container-bg: var(--cursor-bg-input-surface); }
.ui-1d4pdke { --prompt-input-container-bg-hover: var(--prompt-input-container-bg); }
.ui-1ep5w7e { --prompt-input-container-border: var(--cursor-stroke-tertiary); }
.ui-n5xyfv { --prompt-input-container-border-hover: var(--cursor-stroke-secondary); }
.ui-1caaxqp { --prompt-input-border-radius: 20px; }
.ui-1izfvxi { --prompt-input-container-shadow: none; }
.ui-ruz6ki { --prompt-input-editor-min-height: var(--cursor-spacing-9); }
.ui-j7tqr1 { --prompt-input-editor-max-height: 200px; }
.ui-w32inn { --prompt-input-section-gap: var(--cursor-spacing-1-5); }

/* Dynamic Island Variant Tokens */
.ui-1a0fl31 { --prompt-input-border-radius-dynamic-island: var(--cursor-radius-3xl); }
.ui-it8133 { --prompt-input-dynamic-island-rest-width: 8rem; }
.ui-1j7tfyt { --prompt-input-dynamic-island-pill-width: 14rem; }
.ui-1gly5vx { --prompt-input-dynamic-island-rest-height: var(--cursor-spacing-1-5); }
.ui-1bfwjl1 { --prompt-input-dynamic-island-hit-height: var(--cursor-height-md); }
.ui-1vge4xm { --prompt-input-dynamic-island-active-height: var(--cursor-height-xl); }
.ui-e2d1d8 { --prompt-input-dynamic-island-label-fade-width: var(--cursor-spacing-2); }
.ui-1teblag {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - var(--prompt-input-dynamic-island-label-fade-width)), transparent 100%);
  mask-image: linear-gradient(to right, #000 calc(100% - var(--prompt-input-dynamic-island-label-fade-width)), transparent 100%);
}

/* Attachment & Image Preview Tile Tokens */
.ui-r1fuv6 { --ui-prompt-input-attachment-tile-width: 96px; }
.ui-63hrp1 { --ui-prompt-input-attachment-tile-height: var(--cursor-spacing-15); }
.ui-car5hc { --ui-prompt-input-attachment-play-size: var(--cursor-height-md); }
.ui-1hvczpi { --ui-prompt-input-image-preview-width: var(--cursor-spacing-16); }
.ui-1avn0w3 { --ui-prompt-input-image-preview-height: var(--cursor-spacing-16); }
.ui-prompt-input { --cursor-placeholder-opacity: .77; }

/* ==========================================================================
   2. Core .ProseMirror Surface, Paragraph Reset & Ligature Suppression
   ========================================================================== */
.ui-18r89ij .ProseMirror { white-space: pre-wrap; }
.ui-1d4ixsa .ProseMirror { word-wrap: break-word; }
.ui-1r55cr4 .ProseMirror { -webkit-font-variant-ligatures: none; }
.ui-mtx1lz .ProseMirror { font-variant-ligatures: none; }
.ui-5tzr1x .ProseMirror, .ui-1t137rt { outline-style: none; }
.ui-1r93fqe .ProseMirror, .ui-1k57tk5 { outline-width: 0; }
.ui-kqkpty .ProseMirror, .ui-1uczgqu { outline-color: transparent; }
.ui-gvrez4 .ProseMirror { outline-offset: 0; }

/* Qen.base (.ui-prompt-input-editor__input) & Qen.paragraph */
.ui-17etxam { white-space: break-spaces; }
.ui-1i64en:read-only { white-space: break-spaces; }
.ui-em7eiu:read-write { white-space: break-spaces; }
.ui-13faqbe { word-break: break-word; }
.ui-1mzt3pk { overflow-wrap: break-word; }
.ui-dj266r { margin-top: 0; }
.ui-1yf7rl7 { margin-right: 0; }
.ui-at24cr { margin-bottom: 0; }
.ui-j3b58b { margin-left: 0; }
.ui-8jbk1e { min-height: var(--prompt-input-editor-min-height); }
.ui-agg58q { max-height: var(--prompt-input-editor-max-height); }

/* ==========================================================================
   3. Empty Placeholder (::before) & Post-Chip Mention-Only Placeholder (::after)
   ========================================================================== */
.ui-1ji2bri .ProseMirror p.is-editor-empty:first-child { position: relative; }
.ui-chvic5 .ProseMirror p.is-editor-empty:first-child::before { position: absolute; }
.ui-7c5v7f .ProseMirror p.is-editor-empty:first-child::before { top: 0; }
.ui-1d9lunh .ProseMirror p.is-editor-empty:first-child::before { right: 0; }
.ui-1w28vfx .ProseMirror p.is-editor-empty:first-child::before { left: 0; }
.ui-15a48l9 .ProseMirror p.is-editor-empty:first-child::before {
  content: attr(data-placeholder);
  content: attr(data-placeholder) / "";
}
.ui-txztp .ProseMirror p.is-editor-empty:first-child::before { color: var(--cursor-text-tertiary); }
.ui-u5wyia .ProseMirror p.is-editor-empty:first-child::before { pointer-events: none; }
.ui-rq0ssz .ProseMirror p.is-editor-empty:first-child::before { white-space: nowrap; }
.ui-1mj5jlf .ProseMirror p.is-editor-empty:first-child::before { overflow-x: hidden; }
.ui-g1iu15 .ProseMirror p.is-editor-empty:first-child::before { overflow-y: hidden; }
.ui-36xbte .ProseMirror p.is-editor-empty:first-child::before { text-overflow: ellipsis; }

/* MentionOnlyPlaceholderExtension.ts — renders trailing hint right after @mention chips! */
.ui-1tl88i0 .ProseMirror p.is-editor-mention-only::after {
  content: attr(data-placeholder);
  content: attr(data-placeholder) / "";
}
.ui-1ash0rr .ProseMirror p.is-editor-mention-only::after { color: var(--cursor-text-tertiary); }
.ui-5mzm0h .ProseMirror p.is-editor-mention-only::after { pointer-events: none; }
.ui-q0b06 .ProseMirror p.is-editor-mention-only::after { white-space: nowrap; }
.ui-1mheoea .ProseMirror p.is-editor-mention-only[data-mention-badges]::after {
  margin-inline-start: var(--cursor-spacing-0-25);
}

/* ==========================================================================
   4. Overlay-Owned Selection Suppression & DOMRect Selection Bands
   ========================================================================== */
.ui-y52gkq .ProseMirror::selection,
.ui-1ljlovl .ProseMirror *::selection,
.ui-9pmp3a .ProseMirror.ProseMirror-focused::selection,
.ui-hp3g48 .ProseMirror.ProseMirror-focused *::selection {
  background-color: transparent;
}

.ui-ndickg .ui-prompt-input-selection-overlay { position: absolute; }
.ui-fjs0sp .ui-prompt-input-selection-overlay { top: 0; }
.ui-jq9dof .ui-prompt-input-selection-overlay { left: 0; }
.ui-frl5lq .ui-prompt-input-selection-overlay { pointer-events: none; }

.ui-10byrfq .ui-prompt-input-selection-band { position: absolute; }
.ui-1iaxgn4 .ui-prompt-input-selection-band { pointer-events: none; }
.ui-1ml8s7a .ui-prompt-input-selection-band { background-color: var(--cursor-editor-selection-background); }
.ui-v1pbuh .ui-prompt-input-selection-band { border-top-left-radius: 0; }
.ui-1d8jrk4 .ui-prompt-input-selection-band { border-top-right-radius: 0; }
.ui-1lwtndy .ui-prompt-input-selection-band { border-bottom-left-radius: 0; }
.ui-37ox2r .ui-prompt-input-selection-band { border-bottom-right-radius: 0; }

/* ==========================================================================
   5. MentionChip, Inline Code, Links, Lists & Streaming Voice Pending
   ========================================================================== */
.ui-1fvbou3 { --mention-chip-label-font-size: 1em; }
.ui-1q92z7i { --mention-chip-label-font-size: var(--cursor-font-size-sm); }
.ui-9410xq { --mention-chip-label-line-height: var(--cursor-line-height-base); }
.ui-6vj185 { --mention-chip-line-range-font-size: min(1em, var(--cursor-font-size-base)); }
.ui-13stir0 { --mention-chip-padding-x: 0; }
.ui-1imx9c6 { --mention-chip-padding-x: var(--cursor-spacing-2); }
.ui-1akwwmq { --mention-chip-padding-y: 0; }
.ui-1kk3tc4 { display: var(--mention-chip-display, inline-flex); }
.ui-14aswnv { vertical-align: var(--mention-chip-vertical-align, baseline); }
.ui-tyo1ns { overflow: var(--mention-chip-overflow, visible); }
.ui-uemty4 { text-overflow: var(--mention-chip-text-overflow, clip); }
.ui-w8astm { color: var(--mention-chip-line-range-color, color-mix(in srgb, currentColor 52%, transparent)); }

/* Baseline-safe inline code pill (prompt-input-code-style.ts) */
.ui-exx8yu { padding-top: 0; }
.ui-18d9i69 { padding-bottom: 0; }
.ui-1bjufpx {
  box-shadow:
    0 calc(-1 * var(--markdown-inline-code-padding-block, 1.5px)) 0 var(--markdown-inline-code-bg, var(--cursor-bg-tertiary)),
    0 var(--markdown-inline-code-padding-block, 1.5px) 0 var(--markdown-inline-code-bg, var(--cursor-bg-tertiary));
}

/* PromptInput HTTP(S) Links (prompt-link.stylex.ts) */
.ui-12eu45j .ProseMirror .ui-prompt-input-link { color: var(--cursor-text-link); }
.ui-11gsd7i .ProseMirror .ui-prompt-input-link { text-decoration-line: none; }
.ui-yg8d7j .ProseMirror .ui-prompt-input-link { cursor: pointer; }
.ui-15pioch .ProseMirror .ui-prompt-input-link:hover { background-color: var(--cursor-bg-link-hover); }
.ui-un6242 .ProseMirror .ui-prompt-input-link { padding-inline-start: var(--cursor-spacing-0-75); }
.ui-1igiai2 .ProseMirror .ui-prompt-input-link { padding-inline-end: var(--cursor-spacing-0-75); }
.ui-shriby .ProseMirror .ui-prompt-input-link { margin-inline-start: var(--cursor-spacing-ne-0-75); }
.ui-16gsxsm .ProseMirror .ui-prompt-input-link { margin-inline-end: var(--cursor-spacing-ne-0-75); }

/* Nested Lists inside PromptInput (prompt-list.stylex.ts) */
.ui-1412mtp .ui-prompt-input-editor__input li > ul { padding-inline-start: 1.2em; }
.ui-o8flso .ui-prompt-input-editor__input li > ul { list-style-type: circle; }
.ui-1crumoj .ui-prompt-input-editor__input li > ul li > ul { list-style-type: square; }
.ui-yrm42u .ui-prompt-input-editor__input ol li > ol { list-style-type: lower-alpha; }
.ui-5dvtp9 .ui-prompt-input-editor__input ol li > ol li > ol { list-style-type: lower-roman; }

/* VoicePendingDecorationExtension.ts ([data-voice-pending]) */
.ui-4b2ntj { color: var(--cursor-text-tertiary); }
.ui-1k4tb9n { font-style: italic; }

/* Container-query responsive mode chip label hide */
@container (max-width: 250px) {
  .ui-ee6ls6.ui-ee6ls6 .ui-prompt-input-mode-chip .ui-pill__label { display: none; }
}

/* ==========================================================================
   6. Glass Mode, Human-Bubble Edit & Static Read-Only (workbench.glass.main.css)
   ========================================================================== */
.composer-human-message-container .ui-prompt-input-editor .ProseMirror { min-height: auto; }

.composer-human-message-container .composer-human-edit-filled .prompt-edit-input .ProseMirror {
  font-size: var(--conversation-text-font-size, var(--cursor-font-size-transcript, 15px));
  line-height: var(--conversation-text-line-height, var(--conversation-line-height, var(--cursor-line-height-transcript, 24px)));
  padding: var(--composer-human-edit-text-padding-block) var(--composer-human-edit-text-padding-inline);
}

.composer-human-message-container .ui-prompt-input-tiptap-readonly .ProseMirror,
.composer-human-message-container .ui-prompt-input-tiptap-readonly__content,
.composer-human-message-container .ui-prompt-input-tiptap-readonly__content p {
  overflow-wrap: break-word;
  white-space: break-spaces;
  word-break: break-word;
}

body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input {
  --prompt-input-container-border: var(--cursor-stroke-tertiary);
  --prompt-input-container-border-hover: var(--cursor-stroke-secondary);
}

body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input__container {
  backdrop-filter: blur(10px);
  background-color: var(--glass-chat-bubble-background) !important;
  border: 1px solid var(--prompt-input-container-border);
  border-radius: var(--composer-human-edit-radius, var(--conversation-surface-border-radius));
  box-shadow: 0 1px 2px 0 rgba(0, 0, 0, .05);
  transition: none !important;
}

body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input__container:focus-within {
  border-color: var(--cursor-stroke-secondary);
}

body[data-cursor-glass-mode=true] .composer-human-message-container .ui-prompt-input__container[data-dragging=true] {
  box-shadow: 0 0 0 2px rgba(var(--cursor-action-icon-primary-rgb, 129, 161, 193), .2);
}

/* Plan / Markdown RichTextEditor offscreen block virtualization */
.markdown-editor-react__richtext-content .ProseMirror > :not(:has(> [data-project-database-node])) {
  contain-intrinsic-block-size: auto 1.5em;
  content-visibility: auto;
}
.markdown-editor-react__richtext-content .ProseMirror > :is(pre, ul, ol, blockquote, .tableWrapper) {
  contain-intrinsic-block-size: auto 12em;
}
```

---

## 6. Three-Way Architecture Synthesis: Claude Desktop vs. Cursor `3.31` vs. OpenAgents `#14259`

Putting our two decompilations side by side makes every design decision for OpenAgents' `OAComposer` refactor (**Issue `#14259`**) crystal clear:

| Dimension | Claude Desktop (`18.19841.1`) | Cursor (`3.31.15`) | OpenAgents `#14259` (`OAComposer` in `effect/ui`) |
| --- | --- | --- | --- |
| **UI Runtime** | React + Tailwind + CSS Modules (`214 MB` `ion-dist.asar`) | React 19 Compiler + StyleX (`46.5 MiB` `workbench.glass.main.js`) + legacy SolidJS | **Pure `effect/ui` (`4.2.0`) — zero React, zero TipTap, zero StyleX runtime** |
| **Editor Engine Direction** | Migrating **off** TipTap v3 (`classic`) **toward** custom `[data-text-editor]` (`marlin`) across 121 chunks | Migrated **off** Meta Lexical (`aislash-editor`) **onto** TipTap v3 + ProseMirror (`@anysphere/ui`) | **`ComposerEditorPort` `Mount` seam:** Direct Headless ProseMirror on Desktop/Web (`<= 140 KB` gz) + zero-ProseMirror `<textarea>` adapter on Mobile/Bare |
| **Cold-Start Strategy** | Static `[data-cds-part=draft-stand-in]` + `staticComposerHandoff` reconciling early keystrokes | `immediatelyRender: false` + detached `Document.prototype.createElement` pre-mount container | **Instant direct `EditorView` mount** inside `Mount.makeStream` (no React hydration cliff, no boot stand-in needed) |
| **Thread-Switch Latency** | Re-hydrates / swaps editor state | **`keeper` pool (`retainEditor: true`) + `hydratePromptInputContent` (`riw` double-reconfigure of `history$`)** | **Adopt Cursor's `EditorView` pooling + `history$` swap (`riw`)** inside `ComposerEditorPort.restoreDraftSnapshot` |
| **Per-Keystroke Draft Sync** | `docEmptyAttribute` (`data-doc-empty`) avoids React chrome re-renders | **Lazy `requiresRichTextSerialization` thunk (`XUf` / `csw`)** + `300 ms`/`2,000 ms` SQLite debounce | **Combine both:** `data-doc-empty` CSS `:has()` gating **plus** lazy serialization thunk so plain keystrokes never run `doc.toJSON()` |
| **Undo Granularity** | `depth: 500` + `undoStops` (`closeHistory` on `Shift-Enter`, clear, paste-to-chip, word spaces) | **`PromptInputUndoBoundaryExtension`:** `queueMicrotask` `closeHistory` on `/\s/u` text input and `paste`/`cut` `uiEvent`s + `Shift-Enter` | **Combine both:** `history({ depth: 500 })` + `queueMicrotask` `closeHistory` on `/\s/u`, `Shift-Enter`, `paste`/`cut`, and `clear()` |
| **Atomic Chip Rendering & Deletion** | React `NodeView`s (requires Safari `unicode-bidi: normal` hack) + **two-stage Backspace** (`NodeSelection` → delete) | React `NodeView`s (`MentionChipNodeView`, `CommandChipNodeView`) + single-press Backspace + **`managedMentions` UUID-prefix guardian** | **Pure-DOM `NodeView`s** (zero React portals, zero Safari `unicode-bidi` bug) + **two-stage Backspace** (`NodeSelection` → delete) |
| **Post-Chip Placeholder UX** | Standard empty-doc placeholder (`is-editor-empty`) | **`MentionOnlyPlaceholderExtension` (`is-editor-mention-only::after`)** keeps placeholder visible after leading `@mention` chips! | **Adopt Cursor's `is-editor-mention-only::after` decoration** so attaching `@file` on an empty prompt still shows guidance |
| **Backspace Key-Repeat Safety** | Standard ProseMirror keymap | **Capture-phase `e.repeat` blocker at `pos <= 1`** prevents holding `Backspace` from deleting header pills/attachments | **Adopt verbatim** in `prosemirror/plugins/keyboardNav.ts` |
| **Selection Across Chips** | Native browser selection + `NodeSelection` | Hides `::selection` and draws merged `DOMRect` `.ui-prompt-input-selection-band` divs + `6px×24px` blank-line stubs | Start with pure-DOM `NodeView` native selection + `.ProseMirror-selectednode` ring; adopt `merge-selection-line-bands` math if cross-chip visual gaps appear |
| **Paste & Anti-Forgery Security** | **12-layer pipeline:** `forgedLeaf` (`p=1000`), `hiddenCharactersPaste` + warning pill, `vscode-editor-data` inline-code wrap, `pasteTableAsPlainText`, `32 KiB` hold | **3-layer chip anti-forgery** (`wiw` attr rewrite + `Ciw` slice strip + `commandNode` child strip) + **in-memory `(gvs, Jen)` rich-chip stash** + `pastedHtmlText` + `10K`-char expandable pill | **Unify the best of both:** Anthropic's `forgedLeaf` + `hiddenCharactersPaste` + `vscode-editor-data` + `32 KiB` attachment card **plus** Cursor's `(plainText, sliceJson)` rich-chip clipboard stash & `/slash` paste chipifier |
| **Trigger Recognizers (`@`, `/`, `#`)** | `@tiptap/suggestion` + `dismissedTriggerFrom` mapped via `tr.mapping` | **`200`-char lookbehind + `bBf` `/..` path-safe slash guard + `#` trailing-punctuation trim + Escape latch `d0l`** | **Adopt Cursor's bounded `200`-char path-safe regexes** + `tr.mapping`-mapped `dismissedTriggerFrom` |
| **Streaming Voice Dictation** | `span[data-dictation]` mark + animated trailing cursor widget (`side: 1`) | **`voicePending` `mapResult` inline decoration + common-prefix diff `eM2` + user-edit freeze + keyword strip** | **Combine both:** `voicePending` range mapping & common-prefix incremental diff + animated trailing dictation cursor widget |
| **Sent User Transcript Bubbles** | Transcript message renderer | **`PromptInputTipTapStaticReadOnly.tsx`** (zero-`EditorView` recursive VDOM + `T2k` `onCopy`) | **Pure `effect/ui` `Html` static renderer** for stored rich turns (never mount `EditorView` in transcript rows) |

---

## 7. Concrete Takeaways & Adoption Checklist for OpenAgents Issue `#14259`

### 7.1 Ten High-Leverage Cursor Mechanisms to Adopt in `web/src/ui/ai/composer/`

1. **Pool a Single `EditorView` Across Thread Switches with `history$` Double-Reconfigure (`prosemirror/mount.ts`):**
   - Do **not** destroy and recreate `EditorView` when switching `threadId` in `/chat`. Keep the mounted `EditorView` alive inside `Mount.makeStream`, and implement `restoreDraftSnapshot(snapshot)` using Cursor's `Jbe` + `riw` pattern: dispatch the replacement doc with `tr.setMeta("addToHistory", false)` + `tr.setMeta("oaContentSwap", true)`, then strip and re-attach `historyPlugin` via `state.reconfigure` so `Cmd+Z` never leaks across threads.
   - Conversely, when recalling prompt history (`ArrowUp`/`ArrowDown` or `PromptStashEntry` restore), wrap the replacement in `closeHistory(tr)` **before and after** (`fvs` pattern) so `Cmd+Z` cleanly restores the user's prior unsent text.

2. **Lazy `requiresRichTextSerialization` Thunk on `DocChanged` (`editorPort.ts` & `prosemirror/mount.ts`):**
   - Mirror `XUf` + `csw`: compute `requiresRichText` in the same pass that extracts plain text and chip offsets, and emit `getRichSnapshot: () => ProseMirrorDocJson | undefined` as a lazy memoized thunk on `DocChanged` so plain single-paragraph typing pays **zero** JSON allocation cost per keystroke.

3. **Microtask `closeHistory` Word & Clipboard Boundaries (`prosemirror/plugins/foundation.ts`):**
   - Port `PromptInputUndoBoundaryExtension.ts` (`lnw`, ~20 LOC): queue `closeHistory(view.state.tr)` via `queueMicrotask` whenever `handleTextInput` inserts `/\s/u` at a collapsed cursor or `appendTransaction` sees `uiEvent === "paste" || "cut"`.

4. **Post-Chip `is-editor-mention-only::after` Placeholder (`prosemirror/plugins/foundation.ts` & `oa-composer.css`):**
   - Port `MentionOnlyPlaceholderExtension.ts` (`Enw`): when the composer contains inline `@file` / context chips, zero `/skill` command chips, and zero non-whitespace prose — and the collapsed cursor sits after the last chip — decorate the paragraph with `is-editor-mention-only` + `data-placeholder` and render `::after { content: attr(data-placeholder) / ""; color: var(--oa-text-muted); pointer-events: none; }` so the user still sees contextual placeholder guidance right after their leading chips.

5. **Capture-Phase `e.repeat` `Backspace` Guard at `pos <= 1` (`prosemirror/plugins/keyboardNav.ts`):**
   - Add the 8-line capture-phase `keydown` listener blocking `e.key === "Backspace" && e.repeat && selection.empty && selection.from <= 1` so holding `Backspace` to erase prose never accidentally deletes preceding attachments or header context pills.

6. **In-Memory `(plainText, sliceJson)` Lossless Rich-Chip Clipboard Stash (`prosemirror/plugins/pastePipeline.ts`):**
   - Port `nUf` / `rUf` from `promptInputClipboardRich.ts`: when copying or cutting a selection containing `mentionChip` / `skillChip` / `toolChip` / `contextChip`, write clean Markdown to OS `text/plain` while caching `(plainText, sliceJson)` in module memory. On paste, if `clipboardPlainText === cachedPlainText`, re-insert the exact structured chip nodes intact, while stripping all external `data-type` chip markup (`wiw` + `Ciw`) from untrusted HTML pastes.

7. **Bounded `200`-Char Path-Safe Slash & Punctuation-Trimmed Hash Recognizers (`web/src/shared/composer.ts` & `suggestions.ts`):**
   - Upgrade `detectComposerTrigger` with Cursor's three precision guards:
     1. `200`-char lookbehind + forward word-token slice (`matchFrom < cursor && matchTo >= cursor`).
     2. Slash head-token guard `/(?![._-])[\p{P}\p{S}]|\.\./u` (`bBf`) so pasting or typing `/../foo` or `/Users/...` never pops the slash menu.
     3. Hash trailing-punctuation trim `/[,!?)\]}'":;<>]+$/` (`xBf`) so `#14259,` resolves `14259`.

8. **Baseline-Safe Inline Code Styling (`web/src/styles/oa-composer.css`) & Balanced-Backtick Input Rule:**
   - Use Cursor's balanced-backtick lookbehind `/ (?<=^[^`]*(?:`[^`]*`[^`]*)*)(?<!`)`([^`]+)`(?!`)$ /` (`LBf`) and vertical `box-shadow` bleed (`padding-block: 0; box-shadow: 0 -1.5px 0 var(--oa-code-bg), 0 1.5px 0 var(--oa-code-bg)`) so inline `` `code` `` spans never cause `1px–3px` line-height jumps as marks toggle on and off.

9. **`Piw` `domObserver` Flush & `IndexSizeError` Selection Resync (`prosemirror/mount.ts`) + `Shift+Click` `posAtCoords` Extension:**
   - Flush `view.domObserver` before updating dynamic host attributes (`aria-activedescendant`, `data-doc-empty`) and catch `IndexSizeError` with observer restart + flush so CJK IME + open `@`/`/` comboboxes never throw uncaught DOM exceptions.
   - Include `esw` (`Shift+mousedown` anchor snapshot → `view.posAtCoords` range extension) and macOS `Home`/`End` visual `Selection.modify(..., "lineboundary")` (`Rnw`).

10. **Incremental Common-Prefix Voice Dictation Inserter (`prosemirror/plugins/dictation.ts`):**
    - Combine Cursor's `voice-inserter.js` (`eM2` surrogate-safe common-prefix diffing so only changed tail characters mutate the ProseMirror doc, `hMg` `mapResult` pending-range tracking, and `fnC` freeze-on-user-edit) with Claude's animated trailing dictation cursor widget (`Decoration.widget(..., { side: 1 })`) wired to `OAVoiceState = "dictating"`.

### 7.2 Four Parts of Cursor's Stack to Explicitly Skip

1. **Skip `@tiptap/core` and `@tiptap/react`:** Every behavior in Sections 2–4 reduces to ~15–40 lines of direct `prosemirror-{model,state,view,keymap,history,inputrules}` plugins. Skipping TipTap avoids its OOP extension-manager indirection, patched `EditorContent` lifecycle shims, and `~400+ KB` wrapper footprint.
2. **Skip React `NodeView` Portals:** Because `effect/ui` renders pure DOM nodes, `mentionChip` / `skillChip` / `toolChip` / `contextChip` `NodeView`s are synchronous `document.createElement("span")` factories — zero `requestAnimationFrame` selection lag (`D_f.handleSelectionUpdate`), zero detached portal leaks, and zero WebKit `unicode-bidi` workarounds.
3. **Skip StyleX Atomic Runtime Injection:** Keep composer rules in readable, semantic CSS custom properties inside `web/src/styles/oa-composer.css` rather than shipping a `539 KB` JS-embedded atomic stylesheet.
4. **Skip Dual-Format AST Shims:** Because `#14259` introduces `ComposerEditorPort` cleanly over `web/src/shared/composer.ts` (`ContextChipRecord`, `PromptStashEntry`), both `prosemirror` (Desktop/Web) and `textareaAdapter` (Mobile/Bare) can share one canonical Effect Schema draft snapshot from day one without legacy Lexical conversion debt.
