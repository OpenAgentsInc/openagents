# Data Model, Access Control & Document Schema

This document specifies the authorization rules, hard limits, wire contracts, Convex database tables, and shared ProseMirror document schema for OpenAgents Team Docs.

---

## 1. Access Control Model

Authorization logic lives in one dependency-free module—[packages/shared/src/team-doc-access.ts](../../packages/shared/src/team-doc-access.ts)—imported by both Convex (`apps/web/confect/teamDocs.impl.ts`) and the HTTP server memory store (`apps/web/src/server/TeamDocStore.ts`).

### Team Roles & Visibility Modes

- **Team roles (`TeamDocRole`):** `"owner" | "admin" | "member" | "viewer"` (resolved from Convex `teamMembers` via `by_team_account`). A non-member resolves to `null`.
- **Doc visibility (`TeamDocAccess`):** `"team" | "people"`.

### Permission Matrix (`teamDocPermission`)

| Caller Team Role | `access: "team"` | `access: "people"` (caller is creator or in `memberAccountIds`) | `access: "people"` (caller NOT listed) |
|---|---|---|---|
| `null` (not a team member) | No access (`404` / hidden) | No access (`404` / hidden) | No access (`404` / hidden) |
| `"viewer"` | Read-only (`canRead: true, canWrite: false`) | Read-only (`canRead: true, canWrite: false`) | No access (`404` / hidden) |
| `"member"` | Read + Write (`canRead: true, canWrite: true`) | Read + Write (`canRead: true, canWrite: true`) | No access (`404` / hidden) |
| `"admin"` | Read + Write (`canRead: true, canWrite: true`) | Read + Write (`canRead: true, canWrite: true`) | **No access (`404` / hidden)** |
| `"owner"` | Read + Write (`canRead: true, canWrite: true`) | Read + Write (`canRead: true, canWrite: true`) | **No access (`404` / hidden)** |

### Non-Negotiable Security Rules

1. **No admin/owner override on `"people"` docs:** Team owners and admins have zero visibility into a `"people"` doc unless they are the creator or explicitly listed in `memberAccountIds`.
2. **404 invisibility (anti-enumeration):** Every read (`get`, `stepsSince`, `list`) and write (`pushSteps`, `update`, `replaceContent`, `generateImageUploadUrl`, `attachImage`) checks `teamDocPermission` on the server. An unauthorized caller gets `null` (on `get`), empty exclusion (on `list`), or `TeamDocNotFoundError` / HTTP `404` — never `403` for a hidden doc.
3. **403 only for known-visible read-only actions or non-member team creation:** Viewers attempting to create a doc or mutate a visible doc receive `TeamDocAccessDeniedError` / HTTP `403`. Non-members calling `create` on a team receive `TeamDocAccessDeniedError` / HTTP `403`.
4. **Team boundary check on REST paths:** Every `/api/teams/:id/docs/:docId*` route checks `doc.teamId === teamId` in addition to `teamDocPermission`, preventing cross-team doc access via path substitution.
5. **Team membership enforcement on `memberAccountIds`:** Every account ID listed in a `"people"` doc must be an active member of `doc.teamId` (checked via `requireTeamMembers`). Non-members are rejected with `InvalidTeamDocError` / HTTP `400`.
6. **Creator retention (`normalizeTeamDocMembers`):**
   - For `access: "team"`, stored `memberAccountIds` is normalized to `[]`.
   - For `access: "people"`, `createdByAccountId` is always prepended first, followed by trimmed, deduplicated account IDs. A creator cannot accidentally lock themselves out via `update`.
   - A non-creator member **can** remove themselves from a `"people"` doc via `PATCH /api/teams/:id/docs/:docId`; the route returns `{ ok: true, doc: null }` because the caller can no longer read the doc after the update.
7. **Doc creation rules:** Non-members and `"viewer"` roles cannot create docs (`TeamDocAccessDeniedError` / `403`).

---

## 2. Hard Limits & Constants

Defined across [packages/shared/src/team-docs.ts](../../packages/shared/src/team-docs.ts), [packages/shared/src/team-doc-access.ts](../../packages/shared/src/team-doc-access.ts), and [apps/web/confect/teamDocs.impl.ts](../../apps/web/confect/teamDocs.impl.ts):

| Constant / Limit | Value | Where Enforced | Rationale |
|---|---|---|---|
| `TEAM_DOC_TITLE_MAX` | `120` chars (min `1` after trim) | Shared (`normalizeTeamDocTitle`), Convex, REST, UI `maxlength` | Bounded header & list row display |
| `TEAM_DOC_JSON_MAX_BYTES` | `900,000` UTF-8 bytes | Shared (`teamDocJsonByteLength`), Convex, Memory store | Stays safely beneath Convex's 1 MiB document size ceiling |
| `TEAM_DOC_STEPS_PER_PUSH_MAX` | `200` steps | Shared, Convex, Memory store, `TeamDocsPage` slice (`PUSH_STEPS_MAX`) | Bounds single-transaction write cost and step payload size |
| `TEAM_DOC_STEPS_KEPT` | `2,000` steps | Shared, Convex (`pruneSteps`, `stepsSince`), Memory store | Keeps step history bounded while tolerating long bursts before forcing reload |
| `PRUNE_BATCH` | `400` rows (`2 × 200`) | Convex (`teamDocs.impl.ts`) | Deletes faster than any single `pushSteps` can insert so table size strictly shrinks |
| `MAX_DOCS_LISTED` | `500` docs | Convex (`teamDocs.impl.ts`) | Caps query read volume on `by_team_updated` |
| `MAX_PEOPLE` | `200` accounts | Convex (`teamDocs.impl.ts`) | Caps `memberAccountIds` array size and membership verification reads |
| `MAX_CLIENT_ID_LENGTH` | `200` chars | Convex (`teamDocs.impl.ts`) | Prevents oversized step metadata |
| `TEAM_DOC_IMAGE_MAX_BYTES` | `10 MiB` (`10 * 1024 * 1024`) | Shared (`teamDocImageProblem`), Convex, REST (`413`), Memory store | Bounds blob storage and base64 REST upload memory |
| `TEAM_DOC_IMAGE_MIME_TYPES` | `image/png`, `image/jpeg`, `image/webp`, `image/gif` | Shared (`isTeamDocImageMimeType`), Convex, REST, UI paste/drop filter | Safe raster image formats only (no SVG script injection) |
| Image caption max length | `300` chars (whitespace collapsed) | UI (`DocImageView.commitCaption`) | Keeps captions concise and single-paragraph |

---

## 3. Wire Types (`packages/shared/src/team-docs.ts`)

```ts
export type TeamDocAccess = "team" | "people"

export const TEAM_DOC_RESET_STEP = "reset"
export const EMPTY_TEAM_DOC_JSON = JSON.stringify({
  type: "doc",
  content: [{ type: "paragraph" }]
})

export interface TeamDocSummary {
  readonly docId: string
  readonly teamId: string
  readonly title: string
  readonly access: TeamDocAccess
  readonly updatedMs: number
  /** Display name or email of the last editor, when known. */
  readonly updatedByName: string | null
}

export interface TeamDocImage {
  readonly imageId: string
  readonly url: string
  readonly mimeType: string
}

export interface TeamDocDetail extends TeamDocSummary {
  readonly memberAccountIds: ReadonlyArray<string>
  /** ProseMirror JSON of the current document, as a string. */
  readonly docJson: string
  readonly version: number
  readonly canWrite: boolean
  readonly archived: boolean
  readonly createdByAccountId: string
  readonly images: ReadonlyArray<TeamDocImage>
}

export interface TeamDocStep {
  /** The version this step produces. */
  readonly version: number
  readonly stepJson: string
  readonly clientId: string
}

export interface TeamDocStepsSince {
  readonly version: number
  readonly steps: ReadonlyArray<TeamDocStep>
}

export interface TeamDocPushResult {
  /** False when `version` was stale; fetch new steps, rebase and retry. */
  readonly ok: boolean
  readonly version: number
}
```

### ID Formats
- **Document ID (`docId`):** `doc_` + 32 hex chars (`crypto.randomUUID().replace(/-/g, "")`) in Convex and server memory store; `doc_<base36>` in client `createMemoryTeamDocsApi`.
- **Image ID (`imageId`):** `img_` + 32 hex chars in Convex and server memory store; `img_<base36>` in client `createMemoryTeamDocsApi`.

---

## 4. Convex / Confect Database Schema

All three tables are additive (introduced in `#14466`, zero migrations on existing tables) and defined via `@confect/core` in `apps/web/confect/tables/`.

### `teamDocs` ([apps/web/confect/tables/teamDocs.ts](../../apps/web/confect/tables/teamDocs.ts))

| Field | Schema Type | Notes |
|---|---|---|
| `docId` | `string` | External stable ID (`doc_<32hex>`) |
| `teamId` | `string` | Owning team ID |
| `title` | `string` | Trimmed, `1..120` chars |
| `access` | `"team" \| "people"` | Visibility scope |
| `memberAccountIds` | `string[]` | Empty when `"team"`; creator-first unique list when `"people"` |
| `docJson` | `string` | Canonical serialized ProseMirror JSON (`<= 900,000` UTF-8 bytes) |
| `version` | `number` | Monotonic integer starting at `0`; incremented by `1` per applied step or reset |
| `archived` | `boolean` *(optional)* | Treated as `false` when absent; archived docs are excluded from `list` but remain addressable by `get` |
| `createdByAccountId` | `string` | Immutable creator account ID |
| `updatedByAccountId` | `string` | Account ID of last content or metadata editor |
| `createdMs` | `number` | Epoch milliseconds |
| `updatedMs` | `number` | Epoch milliseconds (updated on `pushSteps`, `update`, and `replaceContent`) |

**Indexes:**
- `by_docId`: `["docId"]`
- `by_team_updated`: `["teamId", "updatedMs"]` (queried `"desc"`, `.take(500)` in `list`)

### `teamDocSteps` ([apps/web/confect/tables/teamDocSteps.ts](../../apps/web/confect/tables/teamDocSteps.ts))

| Field | Schema Type | Notes |
|---|---|---|
| `docId` | `string` | Parent doc ID |
| `version` | `number` | The resulting doc version produced by this step |
| `stepJson` | `string` | Serialized ProseMirror `Step` JSON, or literal `"reset"` when content was replaced |
| `clientId` | `string` | Originating editor instance UUID (empty string `""` for `"reset"` steps) |
| `accountId` | `string` | Authenticated writer's account ID |
| `createdMs` | `number` | Epoch milliseconds |

**Index:**
- `by_doc_version`: `["docId", "version"]` (queried `gt("version", since)` `"asc"` in `stepsSince`; queried `lte("version", version - 2000)` `"asc"` in `pruneSteps`)

### `teamDocImages` ([apps/web/confect/tables/teamDocImages.ts](../../apps/web/confect/tables/teamDocImages.ts))

| Field | Schema Type | Notes |
|---|---|---|
| `imageId` | `string` | External stable ID (`img_<32hex>`) |
| `docId` | `string` | Parent doc ID |
| `teamId` | `string` | Owning team ID |
| `storageId` | `string` | Convex `_storage` blob ID |
| `mimeType` | `string` | One of `image/png`, `image/jpeg`, `image/webp`, `image/gif` |
| `byteLength` | `number` | Byte size (`1..10,485,760`) |
| `createdByAccountId` | `string` | Uploader's account ID |
| `createdMs` | `number` | Epoch milliseconds |

**Index:**
- `by_doc`: `["docId"]` (collected in `get`; each `storageId` is resolved to a fresh signed URL via `Storage.getUrl`, skipping any missing blobs)

---

## 5. Shared ProseMirror Document Schema

Defined in [packages/shared/src/team-doc-schema.ts](../../packages/shared/src/team-doc-schema.ts). Uses only `prosemirror-model` and `prosemirror-transform` (zero DOM dependency), so it bundles cleanly into the default Convex V8 runtime as well as Node and browsers.

### Nodes

| Node | Group | Content Expression | Attributes | HTML Mapping (`parseDOM` / `toDOM`) | Notes |
|---|---|---|---|---|---|
| `doc` | *(root)* | `block+` | — | — | Always at least one block |
| `paragraph` | `block` | `inline*` | — | `<p>` | Default block |
| `heading` | `block` | `inline*` | `level` (default `1`, clamped `1..3`) | `<h1>`, `<h2>`, `<h3>` | `defining: true` |
| `blockquote` | `block` | `block+` | — | `<blockquote>` | `defining: true` |
| `code_block` | `block` | `text*` (`marks: ""`) | — | `<pre><code>` | `code: true`, `defining: true`, preserves whitespace |
| `horizontal_rule` | `block` | *(empty)* | — | `<hr>` | Leaf block |
| `bullet_list` | `block` | `list_item+` | — | `<ul>` | Unordered list |
| `ordered_list` | `block` | `list_item+` | `order` (default `1`) | `<ol>` | Ordered list |
| `list_item` | — | `paragraph block*` | — | `<li>` | `defining: true`; supports nested lists/blocks |
| `image` | `block` | *(empty)* | `imageId` (required), `alt` (`""`), `caption` (`""`) | `<figure data-image-id data-alt data-caption>` | `atom: true`, `draggable: true`; rendered via `DocImageView` in browser & `DocStatic` in SSR |
| `hard_break` | `inline` | *(empty)* | — | `<br>` | `inline: true`, `selectable: false` |
| `text` | `inline` | — | — | text node | Standard ProseMirror text |

### Marks

| Mark | Attributes | HTML Mapping | Notes |
|---|---|---|---|
| `strong` | — | `<strong>` (parses `<strong>`, `<b>`) | Bold |
| `em` | — | `<em>` (parses `<em>`, `<i>`) | Italic |
| `code` | — | `<code>` | Inline code |
| `link` | `href` (required) | `<a href rel="noopener noreferrer" target="_blank">` | `inclusive: false`; client rendering & commands sanitize via `safeDocHref` (allows only `http://`, `https://`, `mailto:`) |

### Server & Client Validation Helpers

- **`parseTeamDocJson(docJson)`:** Parses JSON, constructs a ProseMirror node via `teamDocSchema.nodeFromJSON`, and runs `node.check()`. Throws on invalid JSON, unknown nodes/marks, or schema violations.
- **`applyTeamDocSteps(docJson, stepJsons)`:** Sequentially deserializes each step with `Step.fromJSON(teamDocSchema, ...)` and applies it to the document, finishing with `doc.check()`. Returns `{ ok: true, docJson }` or `{ ok: false, reason }`. If **any** step in a batch fails, the entire batch is rejected without mutating stored state.
- **`teamDocImageIds(docJson)`:** Walks the parsed document tree and returns every `image` node's `imageId`.
