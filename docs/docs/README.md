# OpenAgents Docs — Comprehensive Feature Specification

**Status:** Shipped v1 (live on `openagents.com` as of 2026-12-07; core commit `714006dae1` / `openagents.com` `65d3412`)  
**Tracking issue:** [#14466](https://github.com/OpenAgentsInc/openagents/issues/14466)  
**Scope:** Team-scoped collaborative rich-text and image documents across OpenAgents Web, Desktop (Electron), Mobile (iOS/Android), HTTP REST API, and Convex/Confect backend.

> **Path disambiguation:** "Docs" in this specification refers to **Team Docs** inside the OpenAgents app (`/teams/:teamId/docs` and `/teams/:teamId/docs/:docId`). The public developer documentation site remains at `/docs` and is unrelated.

---

## Specification Index

| Document | Contents |
|---|---|
| **[README.md](README.md)** *(this file)* | Product overview, capabilities, end-to-end architecture, complete source file map, commit history, and current status |
| **[DATA-AND-SCHEMA.md](DATA-AND-SCHEMA.md)** | Access-control rules, numeric limits, wire types, Convex/Confect tables and indexes, and the shared ProseMirror document schema |
| **[SYNC-AND-API.md](SYNC-AND-API.md)** | Server-authoritative live editing protocol (`prosemirror-collab`), conflict/reset/offline state machine, dual-transport client layer, Convex functions (`teamDocs:*`), and REST API (`/api/teams/:id/docs*`) |
| **[UI-AND-SURFACES.md](UI-AND-SURFACES.md)** | Darklit visual design contract, ProseMirror editor UX, screens and components, platform surface matrix (Web, Desktop, Phone, `/library`), and header/navigation integration |
| **[OPERATIONS-AND-GAPS.md](OPERATIONS-AND-GAPS.md)** | Test suites, production deployment runbook, staging/production verification receipts, and known v1 bugs & architectural limits |
| **[ROADMAP-AND-PLAN.md](ROADMAP-AND-PLAN.md)** | Phased post-v1 engineering plan (Waves D0–D5): launch polish, chat-native agent co-editing, inline comments & presence, multi-tab docs/tables/visuals, personal scope & external sharing, export, scale, and full keyboard accessibility |

---

## 1. Product Purpose & Capabilities

OpenAgents Docs provides a native, shareable document surface inside any OpenAgents team—functioning both as a live collaborative writing tool for humans and as a structured publishing target for agents (such as publishing design showcases, specs, or reports directly into a team).

### What Humans Can Do

- **Browse team docs:** Open **Docs** within a team to view all non-archived docs visible to the caller, ordered newest change first, with last editor display name and relative timestamp.
- **Create & scope visibility:** Create a new doc with one click (`+`) and set access to either:
  - **Team (`"team"`):** Every member of the team can see it (viewers read-only; members/admins/owners write).
  - **People (`"people"`):** Restricted to an explicit list of team member accounts (`memberAccountIds`), always including the creator. Team owners and admins receive **no** elevated override on `"people"` docs.
- **Write with distraction-free formatting:** Edit title and body in a centered `720px` reading/writing column with no persistent toolbar. Format via Markdown-style typing shortcuts (`#`, `##`, `###`, `-`, `1.`, `>`, ```` ``` ````, `---`), keyboard shortcuts, and an inline selection menu (Bold, Italic, Code, Link).
- **Paste or drop images with captions:** Paste from clipboard or drag-and-drop PNG, JPEG, WebP, or GIF images (up to 10 MB each). Images upload directly to storage, render inline with an editable caption (up to 300 characters), and decouple document JSON from expiring signed URLs via opaque `imageId` references.
- **Edit live without reloading:** Multiple readers and writers see edits appear live via server-authoritative `prosemirror-collab` step synchronization. Offline edits remain buffered in the editor and flush automatically when connectivity returns.
- **Manage & share:** Rename inline, toggle visibility (`Team` vs. `People` member checkboxes) with immediate persistence, copy a permission-gated deep link (`/teams/:teamId/docs/:docId`), or archive the doc via the header `···` menu.

### What Agents & Automation Can Do

- **Publish structured documents via REST:** Authenticate as a team member and call `/api/teams/:id/docs*` to create a doc with initial ProseMirror JSON (`POST /api/teams/:id/docs`), upload images (`POST /api/teams/:id/docs/:docId/images`), and atomically replace content (`PUT /api/teams/:id/docs/:docId/content`).
- **Trigger live client reloads:** Calling `replaceContent` appends a synthetic `"reset"` step to `teamDocSteps`, prompting every open human editor to reload the newly published snapshot cleanly.
- **First production use case:** Publishing the Arena Hall showcase doc (`"The system you described"`, 8 embedded screenshots, scoped via `access: "people"` to 2 accounts in the Arena Hall team) live on `openagents.com`.

---

## 2. End-to-End Architecture

```mermaid
flowchart TB
    subgraph Clients["Client Surfaces (@openagentsinc/ui + apps/web)"]
        Web["Web App (/teams/:teamId/docs[/:docId])<br/>TeamDocsPage + TeamDocsLayersConvex"]
        Shells["Desktop & Phone Shells (Electron / iOS / Android)<br/>TeamDocsPage + AppTeamDocsLayers"]
        Stories["Component Library (/library) & Tests<br/>DocEditor / DocPage / DocsList / DocShareSheet<br/>createMemoryTeamDocsApi"]
    end

    subgraph Shared["Shared Contract (@openagentsinc/shared)"]
        Wire["team-docs.ts<br/>Wire Types & Constants"]
        Schema["team-doc-schema.ts<br/>ProseMirror Schema & Step Application"]
        Access["team-doc-access.ts<br/>ACL Rules & Limits"]
    end

    subgraph Server["HTTP Server (apps/web/src/server)"]
        Routes["teamDocsRoutes.ts<br/>8 REST routes under /api/teams/:id/docs*"]
        Store["TeamDocStore.ts<br/>Convex Mode | Memory Mode"]
    end

    subgraph Convex["Convex / Confect Backend (Single Authority)"]
        PublicFn["teamDocs:* (9 public queries/mutations)<br/>RequireAccount middleware"]
        InternalFn["teamDocs:*Internal (9 internal twins)<br/>Admin deploy key auth"]
        Tables[("Convex Tables & Blob Storage<br/>teamDocs | teamDocSteps | teamDocImages | _storage")]
    end

    Web -- "Primary: Convex WebSocket<br/>(reactiveQuery + mutation)" --> PublicFn
    Web -- "Fallback: 2s REST polling<br/>(same-origin fetch)" --> Routes
    Shells -- "Native host cloudApi RPC<br/>(2s REST polling)" --> Routes
    Routes --> Store
    Store -- "CONVEX_URL + deploy key" --> InternalFn
    PublicFn --> Tables
    InternalFn --> Tables

    Web -. uses .-> Shared
    Shells -. uses .-> Shared
    Stories -. uses .-> Shared
    Store -. uses .-> Shared
    PublicFn -. uses .-> Shared
    InternalFn -. uses .-> Shared
```

### Core Architectural Invariants

1. **Single authority, no CRDT:** Convex (or in-memory `TeamDocStore` in local dev/tests) is the sole source of truth for document state and version ordering. `pushSteps` validates the base `version`, applies steps with `teamDocSchema`, writes rows to `teamDocSteps`, updates `teamDocs.docJson` + `version`, and prunes old steps in **one atomic Convex transaction**.
2. **Materialized snapshot + bounded step log:** `teamDocs.docJson` always holds the current document JSON so reads never replay steps. `teamDocSteps` retains the newest `2,000` steps per doc (`TEAM_DOC_STEPS_KEPT`) to support live rebasing; clients that fall further behind or observe a `"reset"` step perform a full snapshot reload.
3. **Zero drift between Convex and Memory stores:** Both `apps/web/confect/teamDocs.impl.ts` and `apps/web/src/server/TeamDocStore.ts` import the exact same permission predicate (`teamDocPermission`), validators (`normalizeTeamDocTitle`, `normalizeTeamDocMembers`, `teamDocImageProblem`), size limits, and ProseMirror step applier (`applyTeamDocSteps`) from `@openagentsinc/shared`.
4. **404 invisibility for unauthorized callers:** Any doc a caller cannot read (non-member of team, or unlisted member on a `"people"` doc—even if team owner/admin) returns `null` / `TeamDocNotFoundError` / HTTP `404` and is omitted from `list`.
5. **URL-independent image references:** Document JSON stores only `{ imageId, alt, caption }` on `image` nodes; signed Convex storage URLs are resolved out-of-band in `TeamDocDetail.images` so expiring URLs never mutate the document or break collaboration history.

---

## 3. Complete Source File Map

### Shared Types, Schema & Access Control (`packages/shared`)
- [packages/shared/src/team-docs.ts](../../packages/shared/src/team-docs.ts) — Wire interfaces (`TeamDocSummary`, `TeamDocDetail`, `TeamDocImage`, `TeamDocStep`, `TeamDocStepsSince`, `TeamDocPushResult`) and shared constants (`TEAM_DOC_TITLE_MAX`, `TEAM_DOC_IMAGE_MAX_BYTES`, `TEAM_DOC_IMAGE_MIME_TYPES`, `TEAM_DOC_STEPS_KEPT`, `TEAM_DOC_RESET_STEP`, `EMPTY_TEAM_DOC_JSON`).
- [packages/shared/src/team-doc-schema.ts](../../packages/shared/src/team-doc-schema.ts) — Shared ProseMirror `teamDocSchema`, `parseTeamDocJson`, `applyTeamDocSteps`, and `teamDocImageIds`.
- [packages/shared/src/team-doc-access.ts](../../packages/shared/src/team-doc-access.ts) — `teamDocPermission`, `normalizeTeamDocTitle`, `normalizeTeamDocMembers`, `teamDocJsonByteLength`, `teamDocImageProblem`, `TEAM_DOC_JSON_MAX_BYTES`, `TEAM_DOC_STEPS_PER_PUSH_MAX`.
- [packages/shared/src/routes.ts](../../packages/shared/src/routes.ts) — Web router definitions `AppRoute.TeamDocs` (`/teams/:teamId/docs`) and `AppRoute.TeamDoc` (`/teams/:teamId/docs/:docId`).
- [packages/shared/src/team-doc-schema.test.ts](../../packages/shared/src/team-doc-schema.test.ts) — Schema parsing, step validation, and image-ID extraction unit tests.

### UI Kit, Editor & Stories (`packages/ui`)
- [packages/ui/src/docs/index.ts](../../packages/ui/src/docs/index.ts) — Package entrypoint (`@openagentsinc/ui/docs`).
- [packages/ui/src/docs/docEditorState.ts](../../packages/ui/src/docs/docEditorState.ts) — DOM-free ProseMirror `EditorState`, input rules, keymap, `writeGuard`, `trailingParagraph`, collab helpers (`docSendable`, `receiveDocSteps`), link/mark commands, and `safeDocHref`.
- [packages/ui/src/docs/docEditorView.ts](../../packages/ui/src/docs/docEditorView.ts) — Framework-free DOM `EditorView` (`createDocEditor`), `DocImageView` (`<figure><img><figcaption>`), upload decorations plugin, `DocBubble` selection menu, paste/drop handlers, and `emptyHint`.
- [packages/ui/src/docs/DocEditor.ts](../../packages/ui/src/docs/DocEditor.ts) — `@effect/ui` `Mount.makeStream` wrapper (`AttachDocEditor`), static SSR renderer (`DocStatic`), and `DocEditor` view.
- [packages/ui/src/docs/DocViews.ts](../../packages/ui/src/docs/DocViews.ts) — `DocPage`, `DocsList`, `formatDocTime`, and `DocShareSheet`.
- [packages/ui/src/docs/TeamDocsApi.ts](../../packages/ui/src/docs/TeamDocsApi.ts) — `TeamDocsApi` interface, `TeamDocRejectedError`, and `createMemoryTeamDocsApi` in-memory authority for stories and tests.
- [packages/ui/styles/darklit-docs.css](../../packages/ui/styles/darklit-docs.css) — Darklit stylesheet (shell tier in `scripts/css-audit.mjs`, imported by `index.css`, `app.css`, and `mobile.css`).
- [packages/ui/src/docs/docFixtures.ts](../../packages/ui/src/docs/docFixtures.ts) + `DocEditor.stories.ts`, `DocPage.stories.ts`, `DocsList.stories.ts`, `DocShareSheet.stories.ts` — `/library` stories.
- [packages/ui/tests/team-docs-editor.test.ts](../../packages/ui/tests/team-docs-editor.test.ts) — Editor convergence, offline buffering, reset reload, image insertion, read-only guard, and link/mark tests.

### Convex / Confect Backend (`apps/web/confect`, `apps/web/convex`)
- [apps/web/confect/tables/teamDocs.ts](../../apps/web/confect/tables/teamDocs.ts) — `teamDocs` table + `by_docId`, `by_team_updated` indexes.
- [apps/web/confect/tables/teamDocSteps.ts](../../apps/web/confect/tables/teamDocSteps.ts) — `teamDocSteps` table + `by_doc_version` index.
- [apps/web/confect/tables/teamDocImages.ts](../../apps/web/confect/tables/teamDocImages.ts) — `teamDocImages` table + `by_doc` index.
- [apps/web/confect/shared/teamAccess.ts](../../apps/web/confect/shared/teamAccess.ts) — `findTeamMembership` and `findTeamRole` lookup against `teamMembers`.
- [apps/web/confect/teamDocs.spec.ts](../../apps/web/confect/teamDocs.spec.ts) — Confect group spec (9 public + 9 internal functions, schemas, tagged errors).
- [apps/web/confect/teamDocs.impl.ts](../../apps/web/confect/teamDocs.impl.ts) — Confect implementations running in the default Convex V8 runtime (no Node dependency).
- [apps/web/convex/teamDocs.ts](../../apps/web/convex/teamDocs.ts) — Convex exported function bindings + generated files under `apps/web/confect/_generated/`.

### HTTP Server & REST API (`apps/web/src/server`)
- [apps/web/src/server/TeamDocStore.ts](../../apps/web/src/server/TeamDocStore.ts) — `TeamDocStore` Effect service (`makeConvex`, `makeMemory`, `layerFromEnv`).
- [apps/web/src/server/routes/teamDocsRoutes.ts](../../apps/web/src/server/routes/teamDocsRoutes.ts) — 8 REST routes under `/api/teams/:id/docs*`.
- [apps/web/src/server/apiRoutes.ts](../../apps/web/src/server/apiRoutes.ts), [apps/web/src/server/createServerLayer.ts](../../apps/web/src/server/createServerLayer.ts), [apps/web/src/server/routes/routeAuth.ts](../../apps/web/src/server/routes/routeAuth.ts) — Route mounting, SSR layer wiring, and route auth registration.

### Web App & Desktop/Phone Shell Integration (`apps/web/src/client`)
- [apps/web/src/client/services/TeamDocsRemoteApi.ts](../../apps/web/src/client/services/TeamDocsRemoteApi.ts) — `createRemoteTeamDocsApi` (Convex live watch + REST fallback polling), `fetchTeamDocsRest`, `teamDocsApiByTeam`.
- [apps/web/src/client/queries/TeamDocsQueries.ts](../../apps/web/src/client/queries/TeamDocsQueries.ts) — `@effect/ui` queries (`TeamDocsListQuery`, `TeamDocQuery`, `TeamDocStepsQuery`, `TeamDocsTeamQuery`), commands (`CreateTeamDocCommand`, `UpdateTeamDocCommand`, `PushTeamDocStepsCommand`, `UploadTeamDocImageCommand`), and `TeamDocsLayersConvex` / `TeamDocsLayersRest` / `TeamDocsNoop`.
- [apps/web/src/client/pages/TeamDocsPage.ts](../../apps/web/src/client/pages/TeamDocsPage.ts) — Shared page component coordinating list view, doc view, collab push loop, offline retries, image upload pipeline, inline title editing, and share sheet.
- Web shell wiring: `App.ts`, `services/SharedCloudLayers.ts`, `slices/SessionViewSlice.ts`, `slices/SettingsAndOverlaysSlice.ts`, `slices/AppTypes.ts`, `commands/SessionCommands.ts`.
- Desktop & phone shell wiring: `OpenAgentsApp.ts`, `app/docsServices.ts`, `app/update/docsHandlers.ts`, `app/views/docsView.ts`, `app/views/sidebarView.ts`, `app/views/headerView.ts`, `app/views/mainShellView.ts`, `app/views/navTreeView.ts`, `app/teamsProjectsState.ts`, `app/msg.ts`, `app/navTargets.ts`, `app/schemas.ts`.
- Integration & play tests: [apps/web/src/tests/TeamDocs.test.ts](../../apps/web/src/tests/TeamDocs.test.ts), [apps/web/src/tests/TeamDocsPage.play.test.ts](../../apps/web/src/tests/TeamDocsPage.play.test.ts), and `OpenAgentsApp.test.ts`.

---

## 4. Implementation History (`#14466`)

All initial v1 implementation commits landed on `main` on 2026-12-07:

| Commit | Summary |
|---|---|
| `9456e569ad` | Initial spec (`docs/team-docs/README.md`), shared wire types, and ProseMirror schema (`packages/shared`) |
| `84664719cc` | `RadioGroup` optional recommendation ring (for Arena Hall showcase) |
| `a93ae16135` | Seven Arena Hall showcase screens + contact sheet in `/library` |
| `f257d8f219` | Convex/Confect tables (`teamDocs`, `teamDocSteps`, `teamDocImages`), 9 public + 9 internal functions, shared ACL rules |
| `fc308fe025` | HTTP `TeamDocStore` (Convex + memory), initial 6 REST routes, 791-line server/Convex test suite |
| `3da650edb9` | `@openagentsinc/ui/docs` editor (`DocEditor`), `DocPage`, `DocsList`, `DocShareSheet`, `darklit-docs.css`, stories, editor tests |
| `7ddb960c9a` | `@effect/ui` queries & commands (`TeamDocsQueries.ts`) over `TeamDocsApi` |
| `ff2bd91853` | `TeamDocsPage`, web routes (`/teams/:teamId/docs*`), `TeamDocsRemoteApi`, 2 REST steps routes, `TeamDocsPage.play.test.ts` |
| `bd353ec010` | Deep-link doc hydration fix, failed-load retry loop, docs list alignment |
| `3462072bf2` | Docs place in Desktop & Phone shells (`AppTeamDocsLayers`, header/navTree/docsHandlers) |
| `d7f4a3fc6e` | Docs row in Desktop/Phone shell sidebar, `OpenAgentsApp.test.ts` coverage, `darklit-docs.css` shell tier registration |

---

## 5. High-Level Status Summary

- **Live in production:** Convex tables/functions deployed to staging and production (`openagents.com` pinned at `714006dae1`); REST API, all 8 signed image URLs (`HTTP 200`), ACL isolation, and live single-browser ProseMirror step persistence (`v2`–`v5`) verified on the live Arena Hall doc.
- **Unverified in production:** Simultaneous two-browser real-time Convex WebSocket push (`TeamDocsLayersConvex`) and native iOS/Android builds.
- **Immediate P0 gaps & post-v1 plan:** See [OPERATIONS-AND-GAPS.md](OPERATIONS-AND-GAPS.md) for current defects (Web header title visibility with sidebar open, missing Web sidebar `Docs` row, missing `API_ROUTE_AUTH_POLICY` entries for `/steps`, `/login?next=...` pre-hydration SSR race, and unbuilt header presence rings) and **[ROADMAP-AND-PLAN.md](ROADMAP-AND-PLAN.md)** for the complete Waves D0–D5 execution plan.
