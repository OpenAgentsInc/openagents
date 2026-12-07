# Docs

> **Note:** This was the initial v1 working spec for `#14466`. The comprehensive, up-to-date specification now lives in [docs/docs/README.md](../docs/README.md) (covering [data & schema](../docs/DATA-AND-SCHEMA.md), [live sync & APIs](../docs/SYNC-AND-API.md), [UI & surfaces](../docs/UI-AND-SURFACES.md), and [operations & known gaps](../docs/OPERATIONS-AND-GAPS.md)).

A doc is a page a team writes together. It holds text and images, and everyone
who has it open sees each change as it is made. Issue: #14466.

Docs here means team documents in the app. The public developer documentation
at `/docs` is a different thing and keeps that path.

## What a person can do

- Open **Docs** in a team and see its docs, newest change first.
- Create a doc. Choose who sees it: the whole team, or named members.
- Write: headings, paragraphs, lists, quotes, code, links, rules, images.
- Paste or drop an image. It uploads and appears in place, with a caption.
- See other people's edits appear while typing, without reloading.
- Rename, change who sees it, or archive it.
- Copy a link. The link opens the doc only for people who can see it.

An agent can do the same through the REST routes below: create a doc, replace
its content, and add images. That is how a session publishes a page for a team.

## Who can see a doc

Each doc has `access`:

- `team`: every member of the team. Viewers read; other roles write.
- `people`: only the accounts in `memberAccountIds`, each of which must be a
  member of the team. The creator is always included. Everyone listed can
  write unless their team role is viewer.

Every read and write checks this on the server. A doc that a caller cannot see
answers as not found, and it does not appear in their list. Team owners and
admins get no extra access to a `people` doc.

## Data (Convex, through Confect)

`teamDocs`

| Field | Type | Notes |
|---|---|---|
| `docId` | string | `doc_` + random id |
| `teamId` | string | |
| `title` | string | 1 to 120 characters |
| `access` | `"team"` or `"people"` | |
| `memberAccountIds` | string[] | used when `access` is `people` |
| `docJson` | string | the current document, ProseMirror JSON |
| `version` | number | count of steps applied; starts at 0 |
| `archived` | boolean, optional | |
| `createdByAccountId`, `updatedByAccountId` | string | |
| `createdMs`, `updatedMs` | number | |

Indexes: `by_docId`, `by_team_updated` (`teamId`, `updatedMs`).

`teamDocSteps`: `docId`, `version` (the version this step produces), `stepJson`,
`clientId`, `accountId`, `createdMs`. Index `by_doc_version`. A step with
`stepJson` equal to `"reset"` means the content was replaced; clients reload.
Steps older than the newest 2,000 of a doc may be deleted.

`teamDocImages`: `imageId` (`img_` + random id), `docId`, `teamId`, `storageId`,
`mimeType`, `byteLength`, `createdByAccountId`, `createdMs`. Index `by_doc`.
Allowed types: PNG, JPEG, WebP, GIF. Limit: 10 MB each.

## Live editing

The server is the single authority; there is no CRDT. Editing uses
`prosemirror-collab`:

1. A client loads the doc (`docJson`, `version`) and subscribes to
   `stepsSince(docId, version)`.
2. When the person types, the client sends its unconfirmed steps with the
   version it is based on (`pushSteps`).
3. The mutation runs as one transaction. If the version is not the doc's
   current version, it refuses, and the client waits for the new steps, rebases
   and sends again. Otherwise it applies the steps to `docJson` with the shared
   schema, stores each step, and raises `version`.
4. Every subscribed client receives the new steps and applies them.

A step that does not apply to the stored document is refused; nothing is
stored. `docJson` is always the current document, so reads never replay steps.

The document schema is in `packages/shared/src/team-doc-schema.ts` and is used
by the editor and by the server. Nodes: `doc`, `paragraph`, `heading` (levels 1
to 3), `bullet_list`, `ordered_list`, `list_item`, `blockquote`, `code_block`,
`horizontal_rule`, `image` (`imageId`, `alt`, `caption`), `hard_break`, `text`.
Marks: `strong`, `em`, `code`, `link` (`href`).

An image node stores only `imageId`. The client resolves it to a URL from the
doc's image list, so image URLs can expire without changing the document.

## Functions (`teamDocs:*`, all require an account)

| Function | Kind | Arguments | Returns |
|---|---|---|---|
| `list` | query | `teamId` | `TeamDocSummary[]`, not archived |
| `get` | query | `docId` | `TeamDocDetail` or null |
| `stepsSince` | query | `docId`, `version` | `{ version, steps: TeamDocStep[] }` |
| `pushSteps` | mutation | `docId`, `version`, `steps: string[]`, `clientId` | `{ ok, version }` |
| `create` | mutation | `teamId`, `title`, `access`, `memberAccountIds` | `{ docId }` |
| `update` | mutation | `docId`, `title?`, `access?`, `memberAccountIds?`, `archived?` | `{ ok }` |
| `replaceContent` | mutation | `docId`, `docJson` | `{ ok, version }` |
| `generateImageUploadUrl` | mutation | `docId` | `{ uploadUrl }` |
| `attachImage` | mutation | `docId`, `storageId`, `mimeType`, `byteLength` | `{ imageId, url }` |

Each has an `*Internal` twin that takes `accountId`, for the HTTP server.
The types are in `packages/shared/src/team-docs.ts`.

## REST (for the desktop and phone shells, the CLI and agents)

All under the existing `/api/teams` prefix, so every native host already allows
them.

| Route | Does |
|---|---|
| `GET /api/teams/:id/docs` | list |
| `POST /api/teams/:id/docs` | create; body `{ title, access, memberAccountIds, docJson? }` |
| `GET /api/teams/:id/docs/:docId` | detail |
| `PATCH /api/teams/:id/docs/:docId` | title, access, members, archived |
| `PUT /api/teams/:id/docs/:docId/content` | replace content; body `{ docJson }` |
| `POST /api/teams/:id/docs/:docId/images` | body `{ mimeType, dataBase64 }`; returns `{ imageId, url }` |
| `GET /api/teams/:id/docs/:docId/steps?since=N` | the steps after version `N`; returns `{ version, steps }` |
| `POST /api/teams/:id/docs/:docId/steps` | body `{ version, steps, clientId }`; returns `{ ok, version }` |

The two `steps` routes carry live editing for a client with no Convex
connection: it polls the first every 2 seconds and sends edits to the second.

## Screens

- Web: `/teams/:teamId/docs` (list) and `/teams/:teamId/docs/:docId` (doc).
- Desktop and phone: a Docs place in the navigation tree; the doc opens in the
  main pane.
- The list is flat rows: title, who changed it last, when. One `+` creates.
- The doc page is the title, then the page. No toolbar at rest: typing
  shortcuts (`#`, `-`, `1.`, `>`, three backticks) and a selection menu for
  bold, italic, code and link. `···` holds Share, Copy link and Archive.
- People who have the doc open show as rings in the header.

## Not in the first version

Comments, version history, presence cursors, tables, embeds of live app
screens, and export. The step log keeps what history needs.

## Operating

### What the server adds to the contract above

- REST response bodies: list returns `{ docs }`; create returns `201` with
  `{ docId, doc }`; detail returns `{ doc }`; `PATCH` returns `{ ok, doc }`
  (`doc` is null when you removed yourself from a `people` doc); `PUT .../content`
  returns `{ ok, version }`; images returns `201` with `{ imageId, url }`.
  Errors are `{ error }` with `400` (not valid), `403` (viewer, or not a
  member of the team), `404` (not found or not visible), `413` (image too big).
- Limits: a document is at most 900,000 bytes of JSON; one `pushSteps` call
  carries at most 200 steps; a `people` doc lists at most 200 accounts. These
  are in `packages/shared/src/team-doc-access.ts`, with the access rule that
  the Convex functions and the in-memory server store both use.
- A step that does not apply fails the mutation with `InvalidTeamDocError`.
  `{ ok: false, version }` only ever means the version was stale.
- `stepsSince` returns a single `reset` step when the log no longer reaches
  back to the version asked for, so a client that fell far behind reloads.
- `createInternal` takes an optional `docJson`. The public `create` does not.
- Editing metadata (`update`) also sets who changed the doc last and when.
- `attachImage` trusts the type and size the caller states, after checking
  that the upload exists. The REST route measures the real bytes itself.

### Where it runs

- The functions are in `apps/web/confect/teamDocs.spec.ts` and
  `teamDocs.impl.ts`; the tables are in `apps/web/confect/tables/teamDoc*.ts`.
  They run in the default Convex runtime, not Node. `prosemirror-model` and
  `prosemirror-transform` bundle for it and need no DOM.
- The HTTP server uses `apps/web/src/server/TeamDocStore.ts`. With `CONVEX_URL`
  and a deploy key set, it calls the `teamDocs:*Internal` functions. Without
  them it keeps docs in memory, and they are lost when the server stops.
- Tests: `pnpm --dir apps/web exec vitest run src/tests/TeamDocs.test.ts`.

### Reaching production

Nothing here is deployed by merging. Two things must ship, in this order:

1. **The Convex functions and tables.** Production is a self-hosted Convex
   backend (`oa-convex-1`, see `apps/web/docs/ARCHITECTURE.md`). After a
   change to a table or spec, run `pnpm --dir apps/web confect:codegen` and
   commit the generated files. Then push `apps/web/convex` to the backend with
   the Convex CLI (`npx convex deploy` from `apps/web`, pointed at the
   self-hosted backend with its URL and admin key). This repo has no script or
   runbook for that step, so confirm the exact command with whoever last
   deployed Convex. The three tables are new and nothing else reads them, so
   the push only adds; there is no data to migrate.
2. **The web server**, through the normal web release, so the REST routes
   exist. If the server ships first, the routes answer with a server error
   until the functions are there.

To check after a deploy: create a doc in a team, type in it from two
accounts, and open it as a team member who is not listed on a `people` doc
(it must not load).

### Known limits

- `list` reads whole docs, content included, so a team with many very large
  docs could reach Convex's per-query read limit. It reads at most 500 docs.
  If that becomes real, move `docJson` to its own table.
- Images are never deleted from storage, even when a doc no longer uses them.
