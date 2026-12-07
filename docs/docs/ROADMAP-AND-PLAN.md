# OpenAgents Docs — Product Plan & Phased Engineering Roadmap

This document specifies the post-v1 roadmap for OpenAgents Docs, taking it from the shipped v1 team document editor (`#14466`) to a complete, agent-native collaborative document system across Web, Desktop, Mobile, and CLI.

Each wave is designed to ship independently behind clean schema additions, preserving v1's core invariants: **server-authoritative `prosemirror-collab` sync**, **404 anti-enumeration**, **zero owner/admin escalation on restricted docs**, and **Darklit visual discipline**.

---

## Wave Overview

| Wave | Focus | Status | Primary Surfaces & Packages |
|---|---|---|---|
| **Wave D0** | Launch Polish, Auth Policy & Storage Hardening | **Implemented in code** *(Convex + web deploy pending)* | `apps/web/src/client`, `apps/web/src/server`, `apps/web/confect` |
| **Wave D1** | Chat-Native Living Docs & Non-Locking Agent Co-Editing | **Implemented in code** *(Convex + web deploy pending)* | `packages/shared`, `packages/ui`, `apps/web/confect`, `apps/web/src/server`, `apps/web/src/mcp`, `apps/web/src/client` |
| **Wave D2** | Inline Comments, `@Agent` Threads, Presence & Version History | Planned | `packages/shared`, `packages/ui/src/docs`, `apps/web/confect` |
| **Wave D3** | Multi-Tab Docs, Tables, Data Visuals, Width Toggle & Templates | Planned | `packages/shared`, `packages/ui/src/docs`, `apps/web/confect` |
| **Wave D4** | Personal Docs, Per-Doc Roles, External/Link Sharing & Governance | Planned | `packages/shared`, `apps/web/confect`, `apps/web/src/server`, `packages/ui` |
| **Wave D5** | Multi-Format Export, Scale Split, Mobile Live Push & Accessibility | Planned | `apps/web`, `packages/ui/src/docs`, `apps/desktop`, `apps/ios`, `apps/android` |

---

## Wave D0 — Launch Polish, Auth Policy & Storage Hardening (P0)

Closes every defect observed during the v1 launch and live production audit before layering new surfaces on top.

### Deliverables
1. **Web header doc title visibility:** Fix `titleHidden` gating in `apps/web/src/client/slices/SessionViewSlice.ts` so `/teams/:teamId/docs/:docId` reliably renders the open doc title whether the sidebar is open or closed.
2. **Web sidebar `Docs` row:** Add a `Docs` navigation row to the Web `Sidebar` (`apps/web/src/client/App.ts`) whenever a team is active, matching Desktop and Phone shells (`apps/web/src/client/app/views/sidebarView.ts`).
3. **Complete route auth policy registration:** Add `GET /api/teams/:id/docs/:docId/steps` and `POST /api/teams/:id/docs/:docId/steps` to `API_ROUTE_AUTH_POLICY` in `apps/web/src/server/routes/routeAuth.ts` (both `"team_member"`).
4. **Eliminate `/login?next=...` pre-hydration redirect race:** Pass the requested `next` query parameter through SSR into `LoginPage` (`apps/web/src/client/pages/LoginPage.ts`) so Google/Apple OAuth links carry `next=/teams/:teamId/docs/:docId` on initial HTML paint rather than waiting for client hydration to swap `/chat`.
5. **Authoritative image metadata verification:** Inspect `_storage` system metadata (`storage.getMetadata(storageId)`) inside `teamDocs:attachImage` (`apps/web/confect/teamDocs.impl.ts`) instead of trusting caller-supplied `mimeType` and `byteLength`.
6. **Two-browser live Convex WebSocket E2E verification:** Exercise two simultaneous signed-in browser sessions editing the same doc over `TeamDocsLayersConvex` (`reactiveQuery` push, concurrent rebasing, live image paste) and record the receipt.

---

## Wave D1 — Chat-Native Living Docs & Non-Locking Agent Co-Editing

Turns Docs from a standalone team page into a first-class living artifact woven into every OpenAgents conversation.

### Product Capabilities
- **Create & revise from any conversation:**
  - Trigger doc creation via `/docs` slash command, a composer output mode selector (**Output → Docs**), or natural-language prompts across Web, Desktop, Mobile, and CLI.
  - Agents ask targeted clarifying questions up front when scope/audience is ambiguous, then draft the doc live in front of the user.
  - On Desktop and Web, active docs open in a **side panel docked beside the chat thread** so the user reads, edits, and directs follow-up passes without switching tabs.
  - In the CLI (`openagents`), creating or editing a doc returns a clickable permission-gated web URL.
  - On Mobile (iOS/Android), users can request a doc in chat, leave the thread while the agent drafts, and open/edit it full-screen from Docs/Library when ready.
- **Context-grounded drafting:** Built-in Agent Q doc tools automatically pull from the active workspace's files, memory, project context, installed skills, and scoped connectors (such as Google Drive, GitHub, or MCP tools) so users never start from a blank page.
- **Non-locking concurrent human + agent editing:**
  - Nothing locks while an agent writes. Users can edit any paragraph at the exact same moment an agent is drafting or revising.
  - **Architecture:** Replace full-body `replaceContent` overwrites for live agent passes with incremental step-level mutations (`pushSteps`) or a server-side ProseMirror structural diff-to-steps compiler (`prosemirror-transform` `ReplaceStep` / `AddMarkStep` batches rebased against current `version`). Reserve `replaceContent` strictly for full imports or explicit resets.
- **Strict permission ceiling & actor attribution:**
  - An agent works on a doc **only** when invoked by a signed-in user and inherits that user's exact permission ceiling (an agent invoked by a viewer cannot edit the doc).
  - Extend `teamDocSteps` with `actorKind: "human" | "agent"` and optional `agentRunId` / `actorLabel` so every change is clearly attributed to either the human or the agent acting on their behalf.
- **CLI & Agent SDK ergonomics:**
  - Ship first-class `openagents docs {list, get, create, edit, share, export}` CLI subcommands and a registered Agent Q tool suite wrapping the server API.

---

## Wave D2 — Inline Comments, `@Agent` Threads, Presence & Version History

Adds collaborative review, in-document agent dialogue, live awareness, and revision inspection.

### 1. Anchored Inline Comments & `@Agent` Threads
- **Data model (`teamDocComments` table):**
  - `commentId`, `docId`, `tabId?`, `threadId`, `parentCommentId?`, `anchorFrom`, `anchorTo`, `anchorVersion`, `anchorQuote` (fallback text anchor if range shifts), `body`, `authorAccountId`, `actorKind: "human" | "agent"`, `resolved: boolean`, `createdMs`, `updatedMs`.
  - Step-mapped anchor tracking in ProseMirror decorations keeps comment ranges aligned as surrounding text changes.
- **UX & responsive layout:**
  - Select text → press `Cmd+Option+M` (`Ctrl+Alt+M` on Windows) or click the Comment action in the selection bubble to open `"Add a comment"` (`Enter` posts, `Shift+Enter` inserts newline, `Escape` discards and restores selection).
  - Support `@mentions` for collaborators and `@Agent` (plus a per-doc sticky **"Send to agent"** checkbox in the comment composer) to dispatch an agent directly from a highlighted passage.
  - When invoked from a comment, the agent applies step-level edits to the doc and posts an in-thread reply explaining what changed and why.
  - Agents can also leave proactive explanatory comments or clarifying questions while drafting.
  - **Responsive placement:** Wide panels render comment cards beside the text column; narrow side panels, Wide-page mode, or layouts with the doc tabs sidebar open collapse comments into clickable margin icons.

### 2. Real-Time Multiplayer Presence
- **Header presence rings:** Display active readers/editors currently viewing the open doc as compact rings/avatars in the shell header (completing the v1 design target).
- **Live selection & cursor awareness:** Ephemeral `teamDocPresence` table (TTL-swept heartbeat every ~10s, keyed by `docId` + `clientId`) broadcasting active cursor position, selection range, and actor badge (`human` vs. `agent` currently drafting) as ProseMirror decorations without polluting `teamDocSteps`.

### 3. Version History UI
- **Snapshot & step timeline (`teamDocSnapshots` table):**
  - Automatically capture full `docJson` snapshots prior to any `replaceContent` reset, on major step intervals (e.g., every 100 steps), or on manual checkpoint creation, paired with the granular `teamDocSteps` log (`2,000` recent steps).
- **UI:**
  - Open Version History from the header `···` menu in a dedicated side panel (or overlay on narrow viewports with full keyboard/Tab reachability).
  - Show timestamp, human/agent attribution, inline diff preview, and one-click restore (which creates a new forward version rather than destructively erasing history).

---

## Wave D3 — Multi-Tab Docs, Tables, Data Visuals, Page Width & Templates

Expands the document model from single-page rich text to structured multi-section workspaces.

### 1. Multi-Tab Documents ("Doc Tabs")
- **Data model (`teamDocTabs` table):**
  - Each doc contains one or more ordered tabs (`tabId`, `docId`, `title`, `order`, `docJson`, `version`, `updatedMs`), like sections of a notebook; v1 single-body docs migrate transparently as the default first tab.
  - `teamDocSteps` scopes by `(docId, tabId, version)` so concurrent edits across tabs never contend on a single version counter.
- **UI:** Collapsible left tab list beside the page column, with a `"Tabs"` toggle button in the doc header/bar and full keyboard traversal.

### 2. Tables in `teamDocSchema`
- Extend `packages/shared/src/team-doc-schema.ts` with `table`, `table_row`, `table_header`, and `table_cell` nodes (backed by `prosemirror-tables`—still zero-DOM on the server for step validation).
- Full keyboard editing: `Tab` / `Shift+Tab` moves between cells (and appends a row at the last cell), plus cell menu controls for adding/removing rows and columns.

### 3. Data-Backed Charts, Diagrams, Graphs & Timelines
- Add a structured `visual` atom block node to `teamDocSchema` (`visualId`, `kind: "chart" | "diagram" | "timeline" | "graph"`, `specJson`, `caption`, `sourceMeta`, `capturedMs`).
- Agents can generate charts, architecture diagrams, graphs, and timelines directly inside a doc from workspace files or connected apps (instead of relying on static screenshots).
- Visuals store an immutable data snapshot so rendering is deterministic and fast; connected-app visuals do not auto-poll, and include an explicit **"Refresh with agent"** action to pull updated data on demand.

### 4. Page Width Toggle & Templates Gallery
- **Page width toggle:** Per-doc or per-view **Standard** (`720px`) vs. **Wide** (`1080px` / fluid) layout toggle—especially useful for tables and wide charts.
- **Templates gallery:** Add a starter gallery accessible from Library → New and the Docs `+` menu (Product Spec, Status Report, Launch Brief, Runbook, Onboarding Guide, Decision Memo), allowing either blank creation or prompt-seeded agent drafting from a template.

---

## Wave D4 — Personal Scope, Per-Doc Roles, External/Link Sharing & Governance

Generalizes ownership, sharing, and enterprise controls beyond same-team sharing.

### 1. Personal (Private-by-Default) Docs
- Relax the mandatory `teamId` constraint: add `scope: "personal" | "team"` and `teamId?: string` on `teamDocs`.
- Docs created from a personal chat or Library start private to the creator (`scope: "personal"`, `ownerAccountId`), appear in the user's personal Docs/Library list, and can later be shared individually or moved into a team.

### 2. Per-Doc Granular Roles (`teamDocGrants` table)
- Replace coarse team-role inheritance with explicit per-doc access grants while retaining **zero admin/owner override** on private/restricted docs:
  - **`viewer`:** Read-only.
  - **`commenter`:** Read + create/reply to comments (cannot mutate doc text; agent invocations limited to read/Q&A).
  - **`editor`:** Read + edit + comment + export.
  - **`owner`:** All editor permissions plus **exclusive** rights to rename, permanently delete, and manage sharing policy.
- Maintain strict 404 anti-enumeration for unauthorized callers across every read, comment, export, and step endpoint.

### 3. External, Group & Link Sharing
- **Named groups:** Share a doc with an entire team or a named group within a team/organization.
- **External email invitations:** Where team/org policy permits, invite collaborators outside the team by email; invitees sign in to OpenAgents with that address and can ask their own agent to work on the doc strictly within their granted role (`viewer` / `commenter` / `editor`).
- **"Anyone with the link":** Opt-in signed-in view-only link mode (`linkAccess: "none" | "signed_in_view"`), requiring an OpenAgents account to open.
- **Archive & permanent delete UX:**
  - Add an **Archived** filter view with one-click restore (`archived: false`).
  - Add owner-only **Permanent Delete** with explicit confirmation warning that deletion removes the doc, its steps, comments, and images permanently with no trash recovery.

### 4. Team & Organization Governance
- Add **Organization / Team Settings → Docs** controls for owners:
  - Master enable/disable toggle for Docs across the organization.
  - Group / custom-role allowlist restricting who can use Docs.
  - Policy toggle controlling external email invitations (off by default for strict orgs) and `"Anyone with the link"` sharing.
  - Member offboarding workflow (ownership transfer or revocation of personal/team doc grants) and audit/compliance event hooks for edits and comments.

---

## Wave D5 — Multi-Format Export, Scale Split, Mobile Live Push & Accessibility

Delivers portability, production scale, mobile real-time parity, and keyboard-first accessibility.

### 1. Multi-Format Export & Downstream Workflows
- **Export menu** (available to `editor` and `owner` roles):
  - **Markdown (`.md`)** — deterministic serializer from `teamDocSchema` (including tables, links, code blocks, and image references).
  - **PDF (`.pdf`)** — print-styled Darklit/light-paper export preserving typography, tables, images, and charts.
  - **Word (`.docx`)** — OOXML export for external stakeholders.
  - **Google Docs** — one-click export via OpenAgents' existing scoped Google Drive OAuth connector.
- **Convert to Presentation:** One-step agent workflow turning a structured doc into a slide deck.

### 2. Backend Scale, Storage GC & Shell Live Push
- **Metadata/body table split (`teamDocBodies`):** Move `docJson` out of `teamDocs` into `teamDocBodies` (keyed by `docId` / `tabId`) so `list` queries read only lightweight metadata rows and never approach Convex per-query read byte limits even for teams with thousands of large docs.
- **Orphaned image garbage collection:** Scheduled Convex cleanup job comparing `teamDocImages` against `teamDocImageIds(docJson)` across live tabs and snapshots (with a safe grace period for in-flight uploads), deleting unreferenced `_storage` blobs.
- **Native Desktop & Mobile live WebSocket sync:** Upgrade `AppTeamDocsLayers` (`apps/web/src/client/app/docsServices.ts`) from 2-second REST polling over `cloudApi` to live Convex WebSocket subscriptions with the same automatic REST fallback used on Web.

### 3. Full Keyboard & Screen-Reader Accessibility
- **In-doc keyboard shortcuts cheatsheet:**
  - Press `Cmd+/` (`Ctrl+/` on Windows) anywhere inside a doc (including read-only docs), or `?` when focus is outside a text input, to open the Docs-specific shortcut reference (`Escape` closes and restores exact prior focus).
  - Handle international keyboard layouts where `/` requires `Shift+7` (avoid collision with numbered-list shortcuts; document `Escape` → `?` fallback).
- **Predictable focus traversal:**
  - Inside document text, `Tab` behaves like a word processor (indent list item, move to next table cell, or move between title and body) and never escapes the editor unexpectedly.
  - `Escape` steps cleanly out of the active popover/bubble, then out of the document body to the Tabs toggle / doc bar, and with repeated `Escape` back to the enclosing shell panel.
  - `Tab` from the panel header traverses: doc bar → doc tabs list (when visible) → comments → document body.
- **Keyboard-accessible formatting toolbar (`Cmd+F6` / `Ctrl+F6`):**
  - Moves focus to the formatting bar with `Left`/`Right` arrow navigation between controls, `Down` arrow to open block-style/list dropdowns, `Return`/`Space` to apply while keeping focus in the bar for chained formatting, and `Escape`/`Tab` to return to the text preserving selection.
- **Screen-reader announcements:**
  - Announce formatting changes (`Cmd+B`, `Cmd+I`, `Cmd+E`, headings, lists, links), sync state transitions, and incoming comment notifications via polite ARIA live regions, verified across Safari, Chrome, and Electron.

---

## Sequencing & Acceptance Discipline

Every wave above must close with:
1. **Schema & contract tests first** (`packages/shared`, `apps/web/src/tests/TeamDocs.test.ts`), including `#authority` / ACL regression tests confirming zero privilege escalation.
2. **Real-app E2E verification** (real browser / Electron / mobile interaction against staging Convex before production deploy — never `/library` stories alone).
3. **Additive Convex dry-run** before any production push, followed by a pre-deploy blast-radius review on `openagents.com`.
