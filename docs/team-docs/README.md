# Docs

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
