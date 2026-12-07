# Live Collaboration Protocol, Convex Functions & REST API

This document specifies how Team Docs synchronizes live edits across clients, how it degrades gracefully when disconnected from Convex, and the full Convex/Confect and HTTP REST API contracts.

---

## 1. Live Editing Protocol (`prosemirror-collab`)

Team Docs uses a **centralized server authority** with operational step rebasing via `prosemirror-collab` (no CRDT). Every editor instance generates a unique `clientId` (`crypto.randomUUID()`).

```mermaid
sequenceDiagram
    participant A as Editor A (clientId: A)
    participant S as Server Authority (Convex / REST)
    participant B as Editor B (clientId: B)

    A->>S: get(docId)
    S-->>A: { docJson, version: 10, images, canWrite }
    A->>S: watchSteps(docId, since: 10)
    B->>S: get(docId)
    S-->>B: { docJson, version: 10, images, canWrite }
    B->>S: watchSteps(docId, since: 10)

    Note over A,B: Concurrent typing at base version 10
    A->>S: pushSteps(version: 10, steps: [sA], clientId: A)
    B->>S: pushSteps(version: 10, steps: [sB], clientId: B)

    Note over S: Transaction 1 (A wins): version 10 -> 11
    S-->>A: { ok: true, version: 11 }
    Note over S: Transaction 2 (B stale): version 10 != 11
    S-->>B: { ok: false, version: 11 }

    S-->>A: watchSteps -> { version: 11, steps: [v11: sA (A)] }
    S-->>B: watchSteps -> { version: 11, steps: [v11: sA (A)] }

    Note over A: Confirms own step sA; collab version = 11
    Note over B: Rebases unsent sB over sA; collab version = 11
    B->>S: pushSteps(version: 11, steps: [sB'], clientId: B)
    Note over S: Transaction 3: version 11 -> 12
    S-->>B: { ok: true, version: 12 }
    S-->>A: watchSteps -> { version: 12, steps: [v12: sB' (B)] }
    S-->>B: watchSteps -> { version: 12, steps: [v12: sB' (B)] }
    Note over A,B: Both editors converge at version 12
```

### Key Protocol Rules

1. **Single-flight push loop (`TeamDocsPage.ts`):**
   - `DocEditor` emits `Sendable { version, steps, clientId }` whenever `prosemirror-collab`'s `sendableSteps(state)` is non-empty, and `Settled` when all local steps are confirmed.
   - `TeamDocsPage` keeps at most **one** `PushTeamDocStepsCommand` in flight (`pushing: true`) and sends at most `PUSH_STEPS_MAX = 200` steps per call.
   - It sends at most one push per base `version` (`sentVersion`) unless the previous state was `"rejected"`. After a stale `{ ok: false, version }` response, the page waits for `watchSteps` to deliver the intervening steps, which triggers `receiveTransaction` in ProseMirror, rebases local edits onto the newer version, and emits a new `Sendable` event with the updated version.
   - If new confirmed steps arrive *before* the in-flight `pushSteps` RPC resolves, `SettledPush` immediately dispatches the next queued `pending` batch if `pending.version !== sentVersion`.

2. **Step-window compaction (`REWATCH_AFTER = 200`):**
   - `TeamDocsPage` opens `TeamDocStepsQuery` starting from `watchVersion = doc.version`.
   - Once `batch.version - watchVersion >= 200`, `ChangedSteps` advances `watchVersion` to `batch.version` so the subscription query window stays small instead of re-reading thousands of historical steps on every reactive invalidation.

3. **Gap detection & full-content reset (`TEAM_DOC_RESET_STEP = "reset"`):**
   - When `replaceContent` runs (e.g., an agent publishing a new page), the server increments `version` by 1 and appends a step with `stepJson: "reset"` and `clientId: ""`.
   - When `stepsSince(docId, version)` sees that the stored step log does not contiguously cover `(version + 1 .. doc.version)` (for instance because steps older than `TEAM_DOC_STEPS_KEPT = 2000` were pruned), it synthesizes a single `"reset"` step at `doc.version`.
   - On the client, `receiveDocSteps` returns `{ _tag: "reload" }` if any fresh step is `"reset"`, if there is a version gap, if `batch.version > current` with no fresh steps, or if step deserialization throws. `DocEditor` emits `NeedsReload`, and `TeamDocsPage` refetches `TeamDocQuery` and increments `loadNonce` to re-initialize ProseMirror cleanly from the authoritative snapshot.

4. **Sync Status State Machine (`TeamDocsSync`):**

| State | Trigger | User-Visible Indicator | Recovery Behavior |
|---|---|---|---|
| `"idle"` | Initial load or `DocEditor` emits `Settled` | None (clean header) | Ready for next edit |
| `"saving"` | Local steps pending / `pushSteps` in flight | Header working `RingGlyph` (`"Saving"`) | Transitions to `"idle"` once server confirms all steps |
| `"offline"` | `TeamDocQuery` fails, `pushSteps` fails transiently (network/5xx/8s Convex timeout) | Coral alert `RingGlyph` (`"Offline"`) + `.oa-docs-note` `"Offline"` | Unsent text stays in ProseMirror; `RetryPushLater` / `RetryLoadLater` retries every `2000ms` (`RETRY_MS`) |
| `"rejected"` | `pushSteps` fails with `TeamDocRejectedError` (HTTP `4xx` except `408`/`429`, or Convex `TeamDocNotFoundError` / `TeamDocAccessDeniedError` / `InvalidTeamDocError`) | Coral alert `RingGlyph` (`"Not saved"`) + `.oa-docs-note` `"Not saved"` | Does **not** auto-retry the rejected batch; retries only if the user makes a new edit |

5. **Image URL refresh (`MissingImage`):**
   - If an `image` node references an `imageId` not present in the editor's image registry—or an `<img>` element fires an `error` event (e.g., expired signed URL)—`DocImageView` emits `MissingImage` once per `imageId`, prompting `TeamDocsPage` to increment `refresh` and reload `TeamDocQuery` for fresh signed URLs.

---

## 2. Dual-Transport Client Layer

Every UI screen talks exclusively to the `@effect/ui` queries and commands in [apps/web/src/client/queries/TeamDocsQueries.ts](../../apps/web/src/client/queries/TeamDocsQueries.ts), backed by a per-team `TeamDocsApi` ([packages/ui/src/docs/TeamDocsApi.ts](../../packages/ui/src/docs/TeamDocsApi.ts)).

| Host Environment | Layer | Transport Behavior |
|---|---|---|
| **Web App (browser, signed in)** | `TeamDocsLayersConvex` (`SharedCloudLayers.ts`) | Resolves `ConvexBrowserClient.getClient()`. When connected: `watchList` and `watchSteps` run live Convex `reactiveQuery` WebSocket subscriptions; `get`, `pushSteps`, `create`, `update`, and 3-step `uploadImage` (`generateImageUploadUrl` → `POST uploadUrl` → `attachImage`) run over Convex with an **8-second timeout** (`runLive`). **Automatic fallback:** if no Convex connection exists, or if a live watch errors or `get` throws, `TeamDocsRemoteApi` transparently falls back to REST polling (`fetchTeamDocsRest`). |
| **Web App (no Convex layer)** | `TeamDocsLayersRest` | Same-origin REST (`credentials: "same-origin"`, `cache: "no-store"`), polling `GET .../docs` and `GET .../steps?since=N` every `2000ms` (`TEAM_DOCS_POLL_MS`). |
| **Desktop (Electron) & Phone (iOS/Android) shells** | `AppTeamDocsLayers` (`apps/web/src/client/app/docsServices.ts`) | Routes REST calls through the native host's `callAppCloudApi(invokeNativeRpc, method, path, body)`. Polls list and steps every `2000ms`. |
| **SSR / No-docs hosts** | `TeamDocsNoop` (`TeamDocsQueriesSsr` + `TeamDocsCommandsNoop`) | Returns empty list / `null` doc / `NO_STEPS`; commands return deterministic failure acks. On hydration, `TeamDocsPage`'s `hydratedSubscription` fires once (`Hydrated`) and bumps `refresh` to trigger live browser fetches. |
| **Stories & Unit Tests** | `createMemoryTeamDocsApi` | Full in-memory authority with optional `Storage` persistence, multi-account `.as(...)` clients, `.setOffline(bool)`, `.seed(...)`, and `.replaceContent(...)`. |

### Polling Backoff (`TeamDocsRemoteApi.ts`)
When polling over REST, `poll()` starts at `pollMs` (`2000ms`), deduplicates unchanged payloads, and doubles the wait up to `4 × pollMs` (`8000ms`) whenever the server returns a non-200 status or throws, resetting immediately to `2000ms` on the next successful response.

---

## 3. Convex / Confect Function Reference (`teamDocs:*`)

Defined in [apps/web/confect/teamDocs.spec.ts](../../apps/web/confect/teamDocs.spec.ts) and implemented in [apps/web/confect/teamDocs.impl.ts](../../apps/web/confect/teamDocs.impl.ts). Every public function uses `RequireAccount` middleware (deriving `accountId` from `CurrentAccount`). Every public function has an exact `*Internal` twin accepting explicit `accountId: string` for server-side invocation via `ConvexAdminClient`.

### Tagged Errors (`TeamDocErrorUnion`)
- `TeamDocNotFoundError({ docId })` — Doc does not exist or caller cannot read it.
- `TeamDocAccessDeniedError({ reason })` — Caller is a `"viewer"` trying to write/create, or not a member of the team on `create`.
- `InvalidTeamDocError({ reason })` — Validation failure (title length, non-member in `memberAccountIds`, `>200` people, `>200` steps, `>900 KB` JSON, step does not apply, invalid schema, bad image MIME/size, missing storage blob, `clientId` > 200 chars).

### Function Table

| Public Name | Internal Twin | Kind | Arguments (excluding `accountId` on Internal) | Return Shape | Key Semantics |
|---|---|---|---|---|---|
| `teamDocs:list` | `listInternal` | Query | `{ teamId }` | `TeamDocSummary[]` | Non-archived visible docs, newest `updatedMs` first, max 500 read. Returns `[]` for non-members. |
| `teamDocs:get` | `getInternal` | Query | `{ docId }` | `TeamDocDetail \| null` | Full doc + fresh signed image URLs + `canWrite`. Returns `null` if missing or unreadable. |
| `teamDocs:stepsSince` | `stepsSinceInternal` | Query | `{ docId, version }` | `{ version, steps: TeamDocStep[] }` | Contiguous steps with `version > arg.version` (max `2000`); returns synthetic `reset` step if pruned/gapped. |
| `teamDocs:pushSteps` | `pushStepsInternal` | Mutation | `{ docId, version, steps: string[], clientId }` | `{ ok, version }` | Atomic check + apply + insert + prune. `{ ok: false, version }` **only** means version mismatch; invalid steps fail with `InvalidTeamDocError`. |
| `teamDocs:create` | `createInternal` | Mutation | `{ teamId, title, access, memberAccountIds }` *(Internal also accepts optional `docJson`)* | `{ docId }` | Creates doc at `version: 0`. Public `create` always starts with `EMPTY_TEAM_DOC_JSON`. |
| `teamDocs:update` | `updateInternal` | Mutation | `{ docId, title?, access?, memberAccountIds?, archived? }` | `{ ok: true }` | Updates metadata and bumps `updatedMs` / `updatedByAccountId`. Enforces creator retention & membership checks. |
| `teamDocs:replaceContent` | `replaceContentInternal` | Mutation | `{ docId, docJson }` | `{ ok: true, version }` | Validates `docJson`, increments `version`, writes `"reset"` step, patches doc, prunes old steps. |
| `teamDocs:generateImageUploadUrl` | `generateImageUploadUrlInternal` | Mutation | `{ docId }` | `{ uploadUrl }` | Requires write access on `docId`; mints a Convex blob upload URL. |
| `teamDocs:attachImage` | `attachImageInternal` | Mutation | `{ docId, storageId, mimeType, byteLength }` | `{ imageId, url }` | Verifies blob exists in `_storage`, validates `mimeType`/`byteLength`, inserts `teamDocImages` row, returns signed URL. |

---

## 4. HTTP REST API Reference (`/api/teams/:id/docs*`)

Implemented in [apps/web/src/server/routes/teamDocsRoutes.ts](../../apps/web/src/server/routes/teamDocsRoutes.ts), backed by [apps/web/src/server/TeamDocStore.ts](../../apps/web/src/server/TeamDocStore.ts). All routes authenticate the caller via `authenticate(req)` (session cookie or bearer token) and declare `authScope: "team_member"`. All `GET` responses include `Cache-Control: no-store`.

### Endpoints

| Method & Path | Request Body / Query | Success Status & Body | Notes |
|---|---|---|---|
| `GET /api/teams/:id/docs` | — | `200` `{ docs: TeamDocSummary[] }` | Newest change first; omits archived & hidden docs |
| `POST /api/teams/:id/docs` | `{ title, access, memberAccountIds?, docJson? }` | `201` `{ docId, doc: TeamDocDetail \| null }` | `docJson` optional (agent/CLI publishing) |
| `GET /api/teams/:id/docs/:docId` | — | `200` `{ doc: TeamDocDetail }` | `404` if missing, hidden, or wrong `teamId` |
| `PATCH /api/teams/:id/docs/:docId` | `{ title?, access?, memberAccountIds?, archived? }` | `200` `{ ok: true, doc: TeamDocDetail \| null }` | `doc` is `null` if caller removed themselves from a `"people"` doc |
| `PUT /api/teams/:id/docs/:docId/content` | `{ docJson }` | `200` `{ ok: true, version }` | Replaces full content and records a `"reset"` step |
| `POST /api/teams/:id/docs/:docId/images` | `{ mimeType, dataBase64 }` | `201` `{ imageId, url }` | Strips optional `data:...;base64,` prefix; rejects oversized base64 pre-decode (`413`); validates decoded byte size & MIME type |
| `GET /api/teams/:id/docs/:docId/steps?since=N` | Query `since` (integer `>= 0`, default `0`) | `200` `{ version, steps: TeamDocStep[] }` | Used by polling clients without a Convex socket |
| `POST /api/teams/:id/docs/:docId/steps` | `{ version, steps: string[], clientId }` | `200` `{ ok, version }` | Used by polling clients without a Convex socket |

### Error Response Contract
All errors return `{ "error": "<message>" }` with standard HTTP status codes:
- `400` — Validation error (`InvalidTeamDocError`, malformed JSON, bad `since`, bad MIME type or empty image).
- `403` — Permission denied (`TeamDocAccessDeniedError`: viewer trying to write/create, or non-member creating in a team).
- `404` — Doc not found, caller not allowed to view it, or `doc.teamId !== :id`.
- `413` — Image exceeds `10 MiB` (checked both on base64 length before decoding and on decoded `Uint8Array` length).
- `502` — Upstream Convex storage upload failure during `addImage`.

### `TeamDocStore` Modes (`TeamDocStore.layerFromEnv`)
- **Convex mode (`mode: "convex"`):** Active whenever `resolveConvexAdminEnv()` finds `CONVEX_URL` + Convex deploy/admin key. Delegates every call to `teamDocs:*Internal`; for `addImage`, fetches an upload URL, `POST`s raw bytes directly to Convex storage, then calls `attachImageInternal`.
- **Memory mode (`mode: "memory"`):** Active when Convex admin env is absent (local dev, tests). Stores docs in a process-local `Map` and images as `data:<mime>;base64,...` URLs, using `TeamProjectStore.getTeam` for roles/member names and strictly monotonic `updatedMs` (`Math.max(Date.now(), doc.updatedMs + 1)`). Data is ephemeral and lost on server restart.

### Agent Publishing Recipe (Example Flow)

An agent publishing a rich doc with images into a team follows three REST calls:
1. `POST /api/teams/:id/docs` with `{ title, access: "people", memberAccountIds: [acctA, acctB] }` → obtains `docId`.
2. For each image: `POST /api/teams/:id/docs/:docId/images` with `{ mimeType: "image/png", dataBase64 }` → obtains `imageId`.
3. `PUT /api/teams/:id/docs/:docId/content` with `{ docJson }` containing ProseMirror nodes referencing each `imageId` on `image` nodes → publishes atomically and triggers live reloads for any open readers.
