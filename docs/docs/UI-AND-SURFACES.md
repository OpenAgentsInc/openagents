# UI, Editor UX & Cross-Platform Surfaces

This document specifies the visual design rules, ProseMirror editor interaction model, `@openagentsinc/ui/docs` components, and navigation/header wiring across Web, Desktop, Mobile, and `/library`.

---

## 1. Visual Design Contract (`packages/ui/styles/darklit-docs.css`)

`darklit-docs.css` is registered at the **`shell`** tier in `scripts/css-audit.mjs`, scoped under `@layer oa.workbench`, and imported by all three UI entry points (`packages/ui/styles/index.css`, `app.css`, `mobile.css`).

### Styling Rules
- **Tokens only, zero box-shadows:** Uses Darklit CSS custom properties (`--oa-void`, `--oa-ink-primary`, `--oa-ink-body`, `--oa-ink-faint`, `--font-sans`, etc.).
- **Typography:** Inter (`--font-sans`) everywhere outside code blocks/inline code; nothing smaller than `12px`.
  - Document title (`.oa-doc-title`): `28px` / `34px` line-height, weight `500`, `-0.02em` tracking (identical styling whether rendered as editable `<input>` for writers or `<h1>` for viewers).
  - Body text (`.oa-doc-content`): `15px` / `24px` line-height, weight `400`, `-0.006em` tracking, `font-variant-ligatures: none`.
  - Headings: `h1` `24px/30px`, `h2` `20px/26px`, `h3` `15px/24px` (all weight `500`, `--oa-ink-primary`).
- **Layout:** Single vertical scroller (`.oa-doc-page`) centering one `max-width: 720px` column (`.oa-doc-column`, padding `32px 24px 96px` desktop; `20px 16px 96px` below `640px`).
- **No toolbar at rest:** Formatting controls appear only when text is selected (`DocBubble`).
- **Radii & motion:** Radii restricted to `8px` / `12px` / `9999px`; single motion curve at `140ms` with reduced-motion fallback.

---

## 2. ProseMirror Editor UX (`packages/ui/src/docs/`)

The editor is cleanly split into three layers:
1. **`docEditorState.ts`** — DOM-free ProseMirror `EditorState`, plugins, keymaps, input rules, collab helpers (unit-testable in Node).
2. **`docEditorView.ts`** — Framework-free DOM `EditorView` (`createDocEditor`), image node view, upload placeholders, floating selection bubble.
3. **`DocEditor.ts`** — `@effect/ui` `Mount.makeStream` bridge (`AttachDocEditor`) + static SSR renderer (`DocStatic`).

### SSR & Progressive Mount (`DocStatic` → `AttachDocEditor`)
- On SSR, test hosts, and initial first paint, `DocEditor` renders `DocStatic` (plain HTML matching the exact same semantic tags and CSS classes as ProseMirror).
- When mounted in a browser, `AttachDocEditor` instantiates `createDocEditor`, sets `data-pm-mounted="true"` on `.oa-doc-editor-host` (hiding `.oa-doc-static` via CSS), and emits `{ _tag: "Ready" }` so `TeamDocsPage` stops rendering the static duplicate (`showStatic: !model.ready`).

### Typing Shortcuts (Input Rules)

| Typing at Start of Block | Resulting Block |
|---|---|
| `# ` / `## ` / `### ` | `heading` level 1 / 2 / 3 |
| `- ` / `+ ` / `* ` | `bullet_list` |
| `1. ` (or `N. `) | `ordered_list` (respecting starting `order`) |
| `> ` | `blockquote` |
| ```` ``` ```` | `code_block` |
| `---` on an empty paragraph | `horizontal_rule` followed by an empty `paragraph` (cursor placed in new paragraph) |

### Keyboard Shortcuts (`docKeymap` + `baseKeymap`)

| Shortcut | Action |
|---|---|
| `Mod-z` | Undo (`prosemirror-history`) |
| `Shift-Mod-z` / `Mod-y` | Redo |
| `Mod-b` | Toggle `strong` (Bold) |
| `Mod-i` | Toggle `em` (Italic) |
| `Mod-e` | Toggle `code` (Inline code) |
| `Enter` | Split list item (or default paragraph split) |
| `Tab` / `Shift-Tab` | Indent (`sinkListItem`) / outdent (`liftListItem`) list item |
| `Backspace` (at start of first block in list item) | Lift item out of list |
| `Backspace` (at start of `heading` or empty `code_block`) | Convert block to `paragraph` |
| `Shift-Enter` / `Mod-Enter` | Exit code block (`exitCode`), or insert `hard_break` (`<br>`) |
| `Cmd+Click` / `Ctrl+Click` on a link | Opens sanitized `href` in a new tab (`noopener,noreferrer`) |

### Selection Bubble Menu (`DocBubble`)
- Appears above (or below if near the top edge) any non-empty `TextSelection` while the editor has focus, the caller can write, and the cursor is not inside a `code_block`.
- Provides four buttons (`role="toolbar"`, `aria-label="Format"`): **B** (Bold), **I** (Italic), **Code** (`</>`), and **Link**.
- Clicking **Link** when already linked removes the link; otherwise swaps the bubble into a URL input (`Enter` applies with `https://` auto-prefixing and `safeDocHref` validation; `Escape` or blur cancels).
- **Smart URL paste:** Pasting a plain `http://` or `https://` URL (outside code blocks) wraps the active selection in a `link` mark, or inserts the URL as a linked text span if the selection is collapsed.

### Image Nodes, Paste/Drop & Captions (`DocImageView` + `uploadsPlugin`)
- **Paste or drag-and-drop** of supported image files (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) immediately inserts an inline widget decoration (`"Uploading"`) at the caret or drop coordinates while uploading asynchronously.
- On upload completion, the widget is replaced by an atomic `image` node (`insertDocImage`, replacing an empty paragraph if dropped on one) and immediately renders from the returned URL.
- On upload failure, the widget updates to `"Couldn't upload"` (`data-state="failed"`) and dismisses automatically on the next local edit.
- **Inline caption editing:** `<figcaption class="oa-doc-caption">` is `contenteditable="true"` for writers (`false` for viewers). Edits normalize whitespace, clamp to `300` characters, and dispatch a ProseMirror `setNodeAttribute(pos, "caption", text)` step so captions sync live just like body text. Pressing `Enter` or `Escape` moves selection cleanly after the figure.
- **Empty doc hint:** When writable and containing only a single empty paragraph, `emptyHint` decorates it with `data-placeholder="Start writing"`.
- **Read-only write guard (`writeGuard`):** When `canWrite` is `false`, `editable` returns `false` and `filterTransaction` rejects every local doc-changing transaction while still permitting remote `DOC_REMOTE_META` transactions so viewers watch live edits in real time.
- **Trailing paragraph guard (`trailingParagraph`):** Automatically appends an empty paragraph whenever a local edit ends the document with a non-paragraph/non-heading block (such as an image, horizontal rule, or code block), ensuring writers always have a place to click and type below it.

---

## 3. Screens & Components

### `DocsList` ([packages/ui/src/docs/DocViews.ts](../../packages/ui/src/docs/DocViews.ts))
- Flat `RowList` (`data-testid="docs-rows"`) of non-archived visible docs.
- Each row (`data-testid="docs-row-<docId>"`, button `docs-open-<docId>`) displays:
  - Doc `title`
  - Last editor's `updatedByName` (when present)
  - Relative timestamp via `formatDocTime(updatedMs, nowMs)`: `"now"` (`<60s`), `Nm` (`<60m`), `Nh` (`<24h`), `Nd` (`<7d`), then `"Mon D"` (e.g., `"Dec 7"`).
- Header row shows one `+` ghost icon button (`data-testid="docs-new"`, hidden for viewers where `canCreate === false`), a working `RingGlyph` while loading, or `"No docs"` (`data-testid="docs-empty"`) when empty.

### `DocPage` ([packages/ui/src/docs/DocViews.ts](../../packages/ui/src/docs/DocViews.ts))
- Renders the `720px` column containing:
  - Title field (`data-testid="doc-title"`): `<input type="text" maxlength="120" placeholder="Untitled">` for writers (commits on `change` / Enter / blur via `UpdateTeamDocCommand`), or `<h1>` for viewers.
  - `DocEditor` slot (`data-testid="doc-editor"`).

### `DocShareSheet` ([packages/ui/src/docs/DocViews.ts](../../packages/ui/src/docs/DocViews.ts))
- Small `Dialog` (`title: "Share"`, `data-testid="doc-share-sheet"`) with immediate save on every click:
  - `WordSwitcher` (`data-testid="doc-share-access"`): **Team** (`"team"`) vs. **People** (`"people"`).
  - When `"people"` is selected, renders a `Checkbox` per team member (`data-testid="doc-share-member-<accountId>"`). The doc creator's checkbox is always checked and disabled.
  - For viewers (`canWrite: false`), controls are disabled and display current sharing read-only.

### `TeamDocsPage` ([apps/web/src/client/pages/TeamDocsPage.ts](../../apps/web/src/client/pages/TeamDocsPage.ts))
- Unified page component mounted identically by **both** the Web App and Desktop/Phone shells (`data-testid="team-docs-page"`, `data-view="list" | "doc"`).
- Emits three host events: `OpenedDoc({ docId })`, `ChangedHeader({ title, sync })`, and `ClosedShare()`.
- Shows `"Doc not found"` (`data-testid="doc-missing"`) only after browser hydration confirms the server returned `null`, preventing SSR flash-of-404 on deep links.

---

## 4. Cross-Platform Surface Matrix

| Surface | Entry Points & Routes | Header Behavior | Navigation & Sidebar | Transport |
|---|---|---|---|---|
| **Web App** (`apps/web`) | `/teams/:teamId/docs` (`AppRoute.TeamDocs`)<br/>`/teams/:teamId/docs/:docId` (`AppRoute.TeamDoc`) | Shows `"Docs"` (list) or doc title (open doc), sync `RingGlyph` (`doc-sync-ring`), and `···` menu (`Docs`, `Share`, `Copy link`, `Archive`). *(Known gap: see [OPERATIONS-AND-GAPS.md](OPERATIONS-AND-GAPS.md) regarding title visibility when sidebar is open.)* | Accessible via Navigation Tree (`docs:<teamId>` under Agents), header `···` → `Docs`, and direct URL. *(Known gap: no Web Sidebar row yet.)* | Convex WebSocket live queries/mutations (`TeamDocsLayersConvex`), auto-fallback to 2s REST polling. |
| **Desktop Shell (Electron)** (`OpenAgentsApp`) | `activeView: "docs"`, state in `model.docs` | `appDocsHeaderTitle`, `appDocsHeaderRing`, and `···` menu (`Docs`, `Share`, `Copy link` using `DEFAULT_LIVE_APP_ORIGIN`, `Archive`). | Shown in both **Sidebar** (`app-sidebar-docs-btn`) and **Nav Tree** (`agents:docs`) whenever `activeTeamId !== null` and `authState !== "local_only"`. Personal workspace has no Docs entry. | Native host `cloudApi` RPC → REST routes, 2s polling (`AppTeamDocsLayers`). |
| **Phone Shell (iOS / Android)** (`OpenAgentsApp`) | Same `activeView: "docs"` inside `apps/web` WKWebView / mobile bundle | Same `appDocsHeaderTitle`, `appDocsHeaderRing`, and `···` menu; drawer auto-closes on narrow viewports upon opening Docs. | Same Sidebar + Nav Tree entry when a team is active. | Native host `cloudApi` RPC → REST routes, 2s polling (`AppTeamDocsLayers`). |
| **Component Library** (`/library`) | 4 Docs stories: `DocEditor`, `DocPage`, `DocsList`, `DocShareSheet` + 7 Arena Hall showcase screens (`Asks`, `AskCompose`, `Decisions`, `Memory`, `AgentToAgent`, `Connector`, `Tracker`, `ShowcaseIndex`) | Isolated frame rendering | Standard `/library` navigation | `createMemoryTeamDocsApi` + `docFixtures.ts` |
