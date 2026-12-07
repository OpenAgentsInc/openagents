# Testing, Deployment Runbook, Verification Receipts & Known Gaps

This document covers automated test coverage, the production deployment order and safety checks, what was verified vs. unverified during the 2026-12-07 launch, and all known bugs, architectural limits, and post-v1 roadmap items.

---

## 1. Automated Test Suites

| Layer | Test File | Coverage | Command |
|---|---|---|---|
| **Shared Schema** | [packages/shared/src/team-doc-schema.test.ts](../../packages/shared/src/team-doc-schema.test.ts) | Empty doc parsing, valid/invalid step application, `teamDocImageIds` extraction | `pnpm --dir packages/shared test` |
| **UI Editor State** | [packages/ui/tests/team-docs-editor.test.ts](../../packages/ui/tests/team-docs-editor.test.ts) | Two-editor concurrent convergence through one authority, offline buffering + recovery, `"reset"` reload, image insertion, read-only guard while receiving remote steps, URL link paste & mark toggles, `formatDocTime` | `pnpm --dir packages/ui exec vitest run tests/team-docs-editor.test.ts` |
| **Convex + Server Store + REST** | [apps/web/src/tests/TeamDocs.test.ts](../../apps/web/src/tests/TeamDocs.test.ts) | All Convex `teamDocs:*` public/internal functions, `team` vs. `people` ACL isolation (including owner/admin non-escalation), viewer read-only enforcement, version conflicts, step pruning & `"reset"` fallback, memory store parity, and all 8 REST routes including 404/403/400/413 responses | `pnpm --dir apps/web exec vitest run src/tests/TeamDocs.test.ts` |
| **Web Page & DOM Editor** | [apps/web/src/tests/TeamDocsPage.play.test.ts](../../apps/web/src/tests/TeamDocsPage.play.test.ts) | `TeamDocsPage` via `HtmlPlay` (list, create, deep-link load, share sheet, sync states) + real DOM ProseMirror image upload flow & read-only enforcement | `pnpm --dir apps/web exec vitest run src/tests/TeamDocsPage.play.test.ts` |
| **Desktop/Phone Shell** | [apps/web/src/tests/OpenAgentsApp.test.ts](../../apps/web/src/tests/OpenAgentsApp.test.ts) | Sidebar Docs visibility gated by active team (`app-sidebar-docs-btn` absent in Personal, present when team selected), opens `team-docs-page` with `"Docs"` header | `pnpm --dir apps/web exec vitest run src/tests/OpenAgentsApp.test.ts -t "shows Docs once a team is chosen"` |
| **CSS & Architecture Guards** | `scripts/css-audit.mjs`, `apps/web` `check:arch` | Verifies `darklit-docs.css` sheet tier (`shell`), import order, zero dead rules/token resets, and module size/dependency boundaries | `pnpm --dir apps/web verify` |

---

## 2. Production Deployment Runbook

Merging to `OpenAgentsInc/openagents` `main` does **not** deploy Docs to production. Deployment requires two ordered steps — **Convex first, Web server second** — so live routes never call missing Convex functions.

### Order of Operations

1. **Regenerate Confect bindings (whenever tables or `teamDocs.spec.ts` change):**
   ```sh
   pnpm --dir apps/web confect:codegen
   ```
   Commit the generated files under `apps/web/confect/_generated/`.

2. **Dry-run & deploy Convex functions to staging, then production:**
   - Self-hosted Convex instances:
     - Staging: `convex-staging.openagents.com`
     - Production: `oa-convex-1` (see `apps/web/docs/ARCHITECTURE.md`)
   - Always run a schema/push dry-run first and inspect the diff to verify changes are strictly additive before deploying.
   - **Secret hygiene rule:** Admin keys live in mode `600` files under `/Users/christopherdavid/work/.secrets/`. Never `cat`, `echo`, or interpolate secret values in shell commands; pass `--env-file` directly or load quietly inside a subshell (`set -a; source ...; set +a`) that outputs only exit status.

3. **Rehearse end-to-end against staging:**
   - Verify create, `pushSteps`, stale-version refusal (`{ ok: false, version }`), image upload & fetch, `people` doc invisibility to another team member, and local web rendering backed by staging Convex.

4. **Pre-deploy blast-radius check for `openagents.com`:**
   - Before bumping the private `OpenAgentsInc/openagents.com` repo's `vendor/openagents` pin to `main`, run `git log <deployed-sha>..HEAD --oneline` and audit all unrelated commits riding along (billing, auth, sync, model locks). Require explicit owner sign-off when unrelated high-risk changes are bundled.

5. **Ship `openagents.com` (Vercel):**
   - Bump pinned core in `openagents.com`, run its full verification suite (typechecks, architecture/boundary checks, tests, Vercel build), and push to trigger production Vercel deployment.

6. **Post-deploy live smoke check:**
   - Confirm doc load/create/edit from two accounts in a real logged-in browser session, confirm real-time WebSocket step push without reload, and confirm a non-listed team member receives `"Doc not found"` on a `"people"` doc.

---

## 3. Launch Verification Receipts (2026-12-07)

### Verified

- **Staging Convex (`convex-staging.openagents.com`):** Deployed additively; live CRUD, step application, stale-version refusal, image upload + retrieval, and `people` ACL isolation verified against the real backend.
- **Real-storage web rendering:** Local web server backed by staging Convex rendered the published Arena Hall showcase doc (`"The system you described"`, all 8 screenshots, headings, lists, captions) cleanly at `1440px`.
- **Production Convex & `openagents.com`:** Additive Convex deploy succeeded; `openagents.com` pinned core `714006dae1` (commit `65d3412`) and built cleanly on Vercel; Arena Hall doc published live in production with `access: "people"` restricted to 2 accounts (verified non-member gets `"not found"`).
- **Live production browser persistence & edge auth (verified 2026-12-07):** Unauthenticated page requests return `302` → `/login?next=...` (`cache-control: no-store`); unauthenticated REST calls return `401`; all 8 signed image URLs return `HTTP 200`; and 4 real browser ProseMirror `replace` steps (`v2`–`v5`) persisted cleanly to `teamDocSteps` and `teamDocs.docJson`.
- **Automated tests:** All Docs-specific unit, Convex/server, DOM play, and shell tests pass (1,249 web tests passing at release; the 1 red test on `main`, `MultiRuntimeOrchestration.play.test.ts`, was unrelated and caused by `#14457` locking Agent Q).

### Not Yet Verified

- **Simultaneous two-browser Convex WebSocket push (`TeamDocsLayersConvex`):** Single-browser live editing (`v2`–`v5`) is confirmed in production, while concurrent two-user real-time WebSocket step push has not yet been observed with two simultaneous `clientId`s.
- **Built iOS / Android binaries:** Mobile shell integration shares `OpenAgentsApp`, but native iOS/Android builds were not run for `#14466`.

---

## 4. Known Bugs, Architectural Limits & Open Gaps

### P0 — Immediate UI & Policy Bugs

1. **Web header omits doc title when sidebar is open / team context readiness gating:**
   - Reported during staging web verification. In [apps/web/src/client/slices/SessionViewSlice.ts](../../apps/web/src/client/slices/SessionViewSlice.ts) (`renderWorkspaceHeader`), `titleHidden` hides the header title whenever `ctx.teamsProjectsUi && !ctx.teamContextReady` or via layout interaction when the sidebar is open on `/teams/:teamId/docs/:docId`.
2. **Web sidebar lacks a `Docs` row:**
   - Desktop and Phone shells render `Docs` in [apps/web/src/client/app/views/sidebarView.ts](../../apps/web/src/client/app/views/sidebarView.ts) (`app-sidebar-docs-btn`) once a team is active, but the Web `Sidebar` component ([apps/web/src/client/App.ts](../../apps/web/src/client/App.ts)) has no `Docs` item yet. On web, Docs is currently reachable only via the Navigation Tree, the header `···` menu, or direct URL.
3. **Missing `API_ROUTE_AUTH_POLICY` entries for REST `steps` routes:**
   - `GET /api/teams/:id/docs/:docId/steps` and `POST /api/teams/:id/docs/:docId/steps` are declared with `authScope: "team_member"` in `TEAM_DOCS_ROUTE_SPECS` ([apps/web/src/server/routes/teamDocsRoutes.ts](../../apps/web/src/server/routes/teamDocsRoutes.ts)), but were not added alongside the original 6 routes in `API_ROUTE_AUTH_POLICY` in [apps/web/src/server/routes/routeAuth.ts](../../apps/web/src/server/routes/routeAuth.ts).
4. **Presence rings not built:**
   - The initial product goal specified showing active viewers/editors as rings in the header, but no presence heartbeat table, query, or header ring UI exists yet.
5. **Pre-hydration `/login?next=...` SSR race:**
   - Raw SSR HTML on `/login?next=/teams/:teamId/docs/:docId` renders `next=%2Fchat` on the Google/Apple OAuth links until `LoginPage.ts` hydrates and reads `window.location.search`. Clicking OAuth before JS hydrates redirects to `/chat` instead of the doc.

### P1 — Architectural & Security Hardening Limits

6. **`list` reads full `docJson` payloads (scaling ceiling):**
   - `teamDocs:list` queries `teamDocs` via `by_team_updated` (`.take(500)`), reading every doc's full `docJson` (up to `900 KB` each). Large teams with many large docs could hit Convex's per-query read byte limit. **Mitigation path:** split `docJson` out into a separate `teamDocBodies` table keyed by `docId` so `teamDocs` remains a lightweight metadata table (Wave D5).
7. **Orphaned image blobs are never garbage-collected:**
   - Images uploaded to `teamDocImages` / Convex `_storage` remain stored forever even if removed from the document or if the doc is archived. **Mitigation path:** periodic GC job checking `teamDocImageIds(docJson)` with a grace window (Wave D5).
8. **`attachImage` trusts client-reported `mimeType` and `byteLength`:**
   - The REST route (`POST /api/teams/:id/docs/:docId/images`) validates actual decoded bytes before uploading, but direct Convex `teamDocs:attachImage` validates only the caller-supplied `mimeType` and `byteLength` arguments after verifying the blob exists. **Mitigation path:** inspect `_storage` system table metadata (`storage.getMetadata(storageId)`) inside `attachImageForAccount` (Wave D0).
9. **Desktop & Phone shells poll REST every 2 seconds instead of subscribing via Convex:**
   - `AppTeamDocsLayers` tunnels REST calls through native `cloudApi` RPC and polls at `2000ms` (backing off to `8000ms`), adding up to 2s latency compared to Web's live Convex WebSocket push (Wave D5).
10. **Staging housekeeping & secret hygiene follow-up:**
   - Two throwaway teams and three test docs remain on `convex-staging.openagents.com` from the 2026-12-07 rehearsal.
   - Part of the staging admin key was echoed into a local agent transcript during rehearsal; rotating the staging Convex instance secret invalidates it if desired.

### P2 — Post-v1 Roadmap

All planned post-v1 capabilities—chat-native living docs & non-locking concurrent agent co-editing, inline comments & `@Agent` threads, presence & version history UI, multi-tab docs, tables, data-backed charts/diagrams/timelines, page width toggle, templates, personal docs, per-doc `viewer`/`commenter`/`editor`/`owner` roles, external/group/link sharing, org governance, multi-format export (`.md`, `.pdf`, `.docx`, Google Docs, slides), and full keyboard/screen-reader accessibility—are specified in **[ROADMAP-AND-PLAN.md](ROADMAP-AND-PLAN.md)** (Waves D0–D5).
