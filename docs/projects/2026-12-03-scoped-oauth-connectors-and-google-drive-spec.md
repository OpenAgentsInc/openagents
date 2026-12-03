# Scoped Third-Party OAuth Connectors & Google Drive Integration Spec

**Status:** Proposed  
**Date:** 2026-12-03  
**Applies to:** `packages/shared`, `packages/ui`, `apps/web`, `apps/desktop`, `apps/ios`, `apps/android`, `apps/web/confect`, `apps/web/src/mcp`, `apps/web/scripts/oa-project.mjs`

---

## 1. Problem Statement & Goals

OpenAgents needs a single, unified architecture for third-party OAuth connections (starting with **Google Drive**, and scaling cleanly to Gmail, Google Calendar, Slack, Notion, Linear, GitHub, Figma, Jira, Stripe, and custom OAuth MCP servers) that supports:

1. **Multi-level scoping with inheritance:**
   - **Personal Account (`account`)** — private to one user across their own sessions.
   - **Team (`team`)** — attached once to a team and **automatically inherited by all projects in that team** (e.g., mount one Google Drive folder to a team and access it from every project in that team without re-authorizing).
   - **Project (`project`)** — attached directly to a single project, or overriding/narrowing an inherited team mount.
2. **Explicit visibility & access boundaries (`private`, `team`, `public`):**
   - Private personal connections never leak to teammates or public viewers.
   - Team mounts are shared safely among team members and team project agents.
   - Public mounts expose a strictly read-only, resource-jailed slice (e.g., a public Google Drive docs/dataset folder) on public teams and public projects without ever leaking credentials or sibling files.
3. **Identical UI across Desktop, Web, iOS, and Android:**
   - Built once in `@openagentsinc/ui` + `apps/web` and rendered identically in Web, Electron Desktop, iOS (`WKWebView`), and Android (`WebView`), with native-friendly OAuth round-trips on every platform.
4. **Full programmatic control:**
   - First-class REST API, MCP Control Plane tools, and CLI (`oa-project`) so humans, scripts, and agents can connect, browse, mount, inspect, and query third-party resources without requiring manual UI clicks.

### Why Unify Now?

Today (`origin/main`), the codebase has two disconnected connector systems:
- **Account-level Consumer OAuth** (`packages/shared/src/consumer-oauth.ts`, `apps/web/src/server/ConsumerOAuthService.ts`, `ConnectedConsumerAppsSection.ts`): requests `drive.readonly` under `google_workspace`, but is **in-memory only (`Map`)**, has **zero Drive API methods or MCP tools**, has **no UI Connect button**, and cannot be bound to a team or project.
- **Project-level Connectors** (`packages/shared/src/project-connectors.ts`, `apps/web/confect/tables/projectConnectors.ts`, `McpCredentialVault`, `GatewayRoutes.ts`, `ProjectConnectorsPanel.ts`): persisted in Convex and wired into the MCP Gateway, but scoped strictly to a single `projectId`, missing Google Drive, and unaware of team inheritance or visibility.

This spec unifies both into a single **Connection + Scoped Mount** model.

---

## 2. Core Architecture: Connections, Mounts, and Visibility

Every third-party integration is cleanly separated into three orthogonal concepts:

```
┌──────────────────────────────────────────────────────────────────────┐
│ 1. OAuthConnection (Encrypted Credential Principal)                  │
│    ownerScope: "account" | "team" | "project"                        │
│    provider: "google_drive" | "google_workspace" | "slack" | ...     │
│    Stored encrypted (AES-256-GCM + AAD) in Convex. NEVER leaves srv. │
└───────────────────────────────────┬──────────────────────────────────┘
                                    │ 1 : N (one connection can back
                                    ▼        multiple narrowed mounts)
┌──────────────────────────────────────────────────────────────────────┐
│ 2. ConnectorMount (Scoped Resource Binding)                          │
│    targetScope: "account" | "team" | "project"                       │
│    targetId: accountId | teamId | projectId                          │
│    resourceFilter: { rootFolderId, driveId, includeSubfolders, ... } │
│    accessMode: "read_only" | "approval_gated_write" | "read_write"   │
│    visibility: "private" | "team" | "public"                         │
└───────────────────────────────────┬──────────────────────────────────┘
                                    │ Resolved at runtime into live
                                    ▼ MCP tools via McpGateway
┌──────────────────────────────────────────────────────────────────────┐
│ 3. Effective Connector Set (for Account U in Project P of Team T)    │
│    Project Mounts(P) + Inherited Team Mounts(T) + Private Mounts(U)  │
└──────────────────────────────────────────────────────────────────────┘
```

### 2.1 Layer 1 — `OAuthConnection` (Credential Ownership)

An `OAuthConnection` represents an authenticated third-party grant (OAuth 2.1 + PKCE `S256`, or bearer/service-account credential for programmatic/headless use).

- **`ownerScope`**:
  - `"account"`: Owned by a user (`ownerId = accountId`). The user can privately mount it to their own account, or **explicitly delegate** a narrowed resource slice (e.g., one Google Drive folder) as a mount on a Team or Project where they are an authorized member/admin.
  - `"team"`: Owned by a team (`ownerId = teamId`, created by a team `owner`/`admin` using a shared workspace/bot/service account). Survives individual member departures.
  - `"project"`: Owned by a single project (`ownerId = projectId`).
- **Token Security Invariant:** Access tokens, refresh tokens, PKCE verifiers, and service-account private keys are encrypted with AES-256-GCM using `ProviderVaultCrypto.ts` with AAD strictly bound to `oa-oauth:v1:${ownerScope}:${ownerId}:${provider}:${connectionId}`. Raw tokens NEVER appear in Convex public queries, HTTP responses, agent prompts, or logs.

### 2.2 Layer 2 — `ConnectorMount` (Scoped Resource Binding)

A `ConnectorMount` attaches a specific resource boundary from an `OAuthConnection` to a target scope (`account`, `team`, or `project`).

- One Google Drive `OAuthConnection` can back multiple independent mounts:
  - Folder A (`Product Specs`) → mounted on **Team `acme`** (`visibility: "team"`, `accessMode: "read_only"`), inherited by all projects in `acme`.
  - Folder B (`Public Research`) → mounted on **Team `acme`** (`visibility: "public"`, `accessMode: "read_only"`), readable on public team/project pages.
  - Folder C (`Private Scratch`) → mounted on **Account `u_123`** (`visibility: "private"`, `accessMode: "read_write"`), visible only to `u_123`.
- **Credential Delegation Safety:** When a user delegates their personal `OAuthConnection` to a Team or Project mount, teammates and project agents **cannot** browse or access anything outside that mount's `resourceFilter` (enforced server-side via the Resource Jail in §4.2), and they can never extract or reuse the underlying OAuth token to create new mounts.

### 2.3 Layer 3 — Visibility & Access Policy Matrix

Every `ConnectorMount` carries an explicit `visibility` (`"private" | "team" | "public"`) and `accessMode` (`"read_only" | "approval_gated_write" | "read_write"`).

| `visibility` | Allowed `targetScope` | Who Can See Mount Metadata | Who Can Invoke Read Tools | Who Can Invoke Write Tools | Allowed `accessMode` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`private`** | `account`, `team`, `project` | Only `createdByAccountId` | Only `createdByAccountId` (interactive sessions) | Only `createdByAccountId` (per `accessMode`) | Any |
| **`team`** | `team`, `project` (within a team) | Authenticated members of owning team | Team members + autonomous project/team routines | Team members (and routines if `read_write`; human approval card if `approval_gated_write`) | Any |
| **`public`** | `team` (if team is public), `project` (if project is public) | Anyone (including unauthenticated public visitors) | Public read-only viewers & public project agents (rate-limited, strictly jailed) | **NEVER** | **`read_only` ONLY** |

**Hard Visibility Invariants:**
1. A `public` mount MUST fail validation if `accessMode !== "read_only"` or if its `resourceFilter` is unbounded (e.g., mounting the entire root of a user's Google Drive as `public` is forbidden; an explicit `rootFolderId` or Shared Drive folder is required).
2. A `private` mount is NEVER attached to autonomous background routines, shared project coordinator turns visible to other members, or public project snapshots.
3. Changing a Team or Project from `public` to `private` immediately stops public serving of its mounts; changing from `private` to `public` does **not** automatically promote `team` or `private` mounts to `public` (promotion requires explicit user action).

---

## 3. Scope Inheritance & Runtime Resolution

When an agent turn, MCP call, or UI view resolves connectors for a **Project `P`** (which optionally belongs to **Team `T`**) on behalf of **Caller `C`** (an authenticated `accountId`, an autonomous project routine, or `"public"`):

1. **Collect Project Mounts** on `P` (`targetScope = "project", targetId = P.projectId`).
2. **Collect Team Mounts** on `T` (`targetScope = "team", targetId = P.teamId`), **if `P.teamId` is set**:
   - Exclude any team mount explicitly disabled for `P` via a project override record (`ProjectConnectorOverride { projectId, teamMountId, enabled: false }`).
   - If `P` defines an explicit mount with the same `alias` or narrower `resourceFilter`, the project mount takes precedence (or both appear as distinct named mounts if aliases differ).
3. **Collect Personal Mounts** on `C` (`targetScope = "account", targetId = C.accountId`), **only when `C` is an interactive authenticated user** (never for background routines or public viewers).
4. **Filter by Visibility & Caller Authorization** using the matrix in §2.3.
5. **Verify Live Runtime Readiness (`connectorHasLiveRuntime`)**: Only mounts whose underlying `OAuthConnection` has `status === "connected"` (or valid refreshable credentials) and live mounted tools are advertised to the agent runtime — preserving the zero-phantom-tool invariant (`packages/shared/src/project-connectors.ts`).

### Team-to-Project Google Drive Flow (Primary Use Case)

1. User opens **Team Settings → Connectors** (or runs `oa-project connectors mount --team <slug> ...`).
2. User clicks **Connect Google Drive** → completes OAuth 2.1 + PKCE `S256` (or selects an already-connected Google account).
3. User opens the **Drive Folder Picker** (or passes `--folder-id <id>`) and selects the target folder (e.g., `Engineering Knowledge Base`, `folderId: "1AbC...xyz"`).
4. User sets `visibility = "team"`, `accessMode = "read_write"` (default), and `syncMode = "bidirectional"` (default).
5. **Result:** Every existing and future project in that team immediately inherits the mounted folder under `Inherited from Team` in its Connectors tab, sees the synced folder contents in its Project Library, and every agent turn in every project in that team can call live `drive_*` MCP tools (read & write) scoped strictly to `1AbC...xyz`.

---

## 4. Google Drive First-Class Integration

### 4.1 OAuth Provider & Scopes (Read-Write Default)

Add `"google_drive"` (and keep `"google_workspace"` compatible as a superset bundle) in `packages/shared/src/scoped-connectors.ts`.

**Default Decision:** Authenticated `account`, `team`, and `project` Google Drive mounts default to **`accessMode: "read_write"`** so users and agents can both read and create/update/organize files inside the mounted folder without friction. (`visibility: "public"` mounts remain strictly `read_only`.)

| Access Mode | Requested Google OAuth Scopes | Default For |
| :--- | :--- | :--- |
| **`read_write`** (default) | `https://www.googleapis.com/auth/drive`, `openid`, `email` | Private, Team, and Project mounts |
| `approval_gated_write` (optional guardrail) | `https://www.googleapis.com/auth/drive`, `openid`, `email` | High-sensitivity mounts requiring user confirmation per write |
| `read_only` | `https://www.googleapis.com/auth/drive.readonly`, `openid`, `email` | **`public` mounts (mandatory)** or explicitly read-only mounts |

- Always request `access_type=offline` and `prompt=consent` on initial grant to obtain a `refresh_token`.
- Implement single-flight automatic refresh in `OAuthConnectionVault` whenever `expiresAtMs - now < 120_000`.
- Support **Google Service Account JSON** (optional programmatic/team auth mode for headless CI/team drives without interactive browser login), stored with the exact same AES-256-GCM encryption and zero-leakage guarantees.

### 4.2 Server-Side Folder Jail Enforcement (Security Invariant)

Every Google Drive mount stores a `GoogleDriveResourceFilter`:

```ts
export const GoogleDriveResourceFilter = Schema.Struct({
  kind: Schema.Literal("google_drive"),
  rootFolderId: Schema.String,          // Required for team/public mounts; "root" allowed only for private account mounts
  rootFolderName: Schema.String,
  driveId: Schema.optional(Schema.String), // Present for Google Shared Drives
  includeSubfolders: Schema.Boolean,    // Default: true
  syncMode: Schema.Literals(["bidirectional", "pull_only", "mcp_only"]), // Default: "bidirectional"
  allowedMimeTypes: Schema.optional(Schema.Array(Schema.String)),
  maxFileBytes: Schema.optional(Schema.Number) // Default: 10 * 1024 * 1024 (10 MiB)
})
```

**Mandatory Jail Check on Every Drive Tool Call:**
- `drive_list_files(mount_id, folder_id?)`: If `folder_id` is omitted, list `rootFolderId`. If `folder_id` is provided, verify `folder_id === rootFolderId` or (`includeSubfolders === true` and `isDescendantOf(folder_id, rootFolderId)`).
- `drive_search_files(mount_id, query)`: Execute Drive v3 search restricted to the mounted subtree (`'${folderId}' in parents` for direct children, or BFS/cached folder index within `rootFolderId` when `includeSubfolders === true`). Post-filter every returned file through `isDescendantOf(file.id, rootFolderId)` before returning.
- `drive_get_file_metadata(mount_id, file_id)` & `drive_read_file(mount_id, file_id)`: Walk the file's `parents` chain (with a short-lived per-mount ancestry cache, max depth 32, `supportsAllDrives=true&includeItemsFromAllDrives=true`) until reaching `rootFolderId`. If the chain terminates without hitting `rootFolderId`, **fail closed** with `403 forbidden_outside_mount`.
- `drive_create_or_update_file` / `drive_move_file` / `drive_trash_file`: Reject if `accessMode === "read_only"`. Require single-use HMAC-signed approval token if `accessMode === "approval_gated_write"`. Verify both target parent folder and existing file (if updating/moving/trashing) are inside the `rootFolderId` jail. Never permanently delete (`files.delete`); always move to trash (`trashed: true`) so deletions are recoverable.

### 4.3 Google Drive v3 API Adapter, Export Rules & Bidirectional Sync

Implement `GoogleDriveAdapter` in `apps/web/src/server/connectors/GoogleDriveAdapter.ts` calling `https://www.googleapis.com/drive/v3`:
- Always pass `supportsAllDrives=true&includeItemsFromAllDrives=true` so Google Shared Drives work seamlessly.
- **Native Google Workspace Export & Write Mapping**:
  - `application/vnd.google-apps.document` → export `text/markdown` (fallback `text/plain`); write-back via multipart upload converting Markdown/HTML → Google Doc.
  - `application/vnd.google-apps.spreadsheet` → export `text/csv`; write-back via CSV/Sheets update.
  - `application/vnd.google-apps.presentation` → export `text/plain`.
  - `application/vnd.google-apps.drawing` → export `image/svg+xml`.
  - Standard binary/text files (`text/*`, `application/json`, `application/pdf`, etc.) → `files/{fileId}?alt=media` on read and `upload/drive/v3/files` (resumable/multipart) on write, bounded by `maxFileBytes`.

**Automatic + Bidirectional Project Library Sync (`syncMode: "bidirectional"` default):**
Agents have **both** live MCP tools AND synced files in the Project Library (`projectLibraryItems`) across every project in the team:
1. **Incremental Pull Sync (Drive → OpenAgents):**
   - Each synced mount stores a `syncCursor` (`driveStartPageToken`, `lastSyncedMs`, `syncStatus`) in Convex (`connectorSyncState`).
   - Initial mount walks `rootFolderId` (respecting `includeSubfolders` and `maxFileBytes`) and indexes/mirrors files into synced library items tagged with `{ sourceType: "google_drive", mountId, externalFileId, externalModifiedMs, externalChecksum, relativePath }`.
   - Subsequent updates run via Drive `changes.list` using `startPageToken` triggered by: (a) a periodic Convex cron (every 2–5 minutes), (b) optional Google Drive push webhook (`changes.watch`) when configured, and (c) on-demand `drive_sync_now` / UI Refresh button.
   - For **Team mounts**, synced metadata & cached blobs are stored once at the team mount level and projected live into every project in that team (avoiding duplicate storage/sync per project).
2. **Write-Back Sync (OpenAgents → Drive):**
   - When an agent or user creates or edits a Drive-backed item in the Project Library (or calls `drive_create_or_update_file`), OpenAgents writes directly to Google Drive inside the jailed folder and updates the local synced mirror immediately.
   - **Conflict Handling:** Compare `externalModifiedMs` / `md5Checksum` before overwriting. If Drive has a newer concurrent edit, fail the overwrite with `409 sync_conflict` and surface both versions rather than silently clobbering user work.

### 4.4 Live MCP Tools (Agent & Programmatic Surface)

Expose Google Drive through the unified MCP Gateway (`McpGateway` / `ProjectsControlPlane` / `PersonalConnectorsControlPlane`) as first-class tools so every agent runtime (Desktop, Web, Cloud, iOS, Android, external MCP clients) gets identical tool schemas:

| Tool Name | Mode | Parameters | Behavior |
| :--- | :--- | :--- | :--- |
| `drive_list_mounts` | Read | `project_id?`, `team_id?` | Lists resolved Drive mounts visible to the caller (including inherited team mounts and sync status). |
| `drive_list_files` | Read | `mount_id`, `folder_id?`, `page_token?`, `limit?` | Lists files/folders live inside the jailed mount. |
| `drive_search_files` | Read | `mount_id`, `query`, `mime_type?`, `limit?` | Searches files within the jailed subtree. |
| `drive_get_file_metadata` | Read | `mount_id`, `file_id` | Returns name, MIME type, size, modifiedTime, webViewLink, parents (jailed). |
| `drive_read_file` | Read | `mount_id`, `file_id`, `export_format?` | Reads/exports live file contents (jailed, size-bounded). |
| `drive_create_or_update_file` | Write | `mount_id`, `parent_folder_id?`, `file_id?`, `name`, `content`, `mime_type?`, `approval_token?` | Creates or updates a file inside the jailed mount and refreshes the synced library mirror. |
| `drive_create_folder` | Write | `mount_id`, `parent_folder_id?`, `name` | Creates a subfolder inside the jailed mount. |
| `drive_trash_file` | Write | `mount_id`, `file_id`, `approval_token?` | Moves a jailed file to Google Drive Trash (recoverable; never hard-deletes) and marks the synced item removed. |
| `drive_sync_now` | Write | `mount_id` | Triggers an immediate incremental `changes.list` sync between Google Drive and the synced library cache. |

---

## 5. Data Model (Convex / Confect)

### 5.1 `oauthConnections` Table (Server-Internal Vault)

Replaces the in-memory `Map` in `ConsumerOAuthService.ts` and generalizes `mcpCredentials.ts` for first-party and third-party OAuth providers:

```ts
// apps/web/confect/tables/oauthConnections.ts (server-internal; NEVER exposed to public Convex queries)
Schema.Struct({
  connectionId: Schema.String,          // e.g. "conn_<uuid>"
  ownerScope: Schema.Literals(["account", "team", "project"]),
  ownerId: Schema.String,               // accountId | teamId | projectId
  createdByAccountId: Schema.String,
  provider: Schema.String,              // "google_drive" | "google_workspace" | "slack" | "notion" | "github" | ...
  authKind: Schema.Literals(["oauth2_pkce", "bearer", "service_account"]),
  displayName: Schema.String,           // e.g. "Google Drive"
  accountLabel: Schema.String,          // e.g. "chris@openagents.com"
  externalAccountId: Schema.optional(Schema.String),
  grantedScopes: Schema.Array(Schema.String),
  status: Schema.Literals(["connected", "pending", "expired", "revoked", "error"]),
  tokenEnc: Schema.String,              // AES-256-GCM ciphertext (empty string when revoked)
  keyVersion: Schema.String,
  expiresAtMs: Schema.NullOr(Schema.Number),
  lastError: Schema.optional(Schema.String),
  connectedMs: Schema.Number,
  updatedMs: Schema.Number
})
// Indexes: by_connectionId, by_owner (ownerScope, ownerId, updatedMs), by_owner_provider (ownerScope, ownerId, provider)
```

### 5.2 `connectorMounts` Table

Unifies and generalizes `projectConnectors.ts` across `account`, `team`, and `project` scopes:

```ts
// apps/web/confect/tables/connectorMounts.ts
Schema.Struct({
  mountId: Schema.String,               // e.g. "mnt_<uuid>"
  targetScope: Schema.Literals(["account", "team", "project"]),
  targetId: Schema.String,              // accountId | teamId | projectId
  connectionId: Schema.String,          // FK -> oauthConnections.connectionId (or MCP connectorId)
  provider: Schema.String,              // "google_drive" | "slack" | "notion" | "mcp_remote" | ...
  alias: Schema.String,                 // Human-friendly slug/label, e.g. "team-docs"
  displayName: Schema.String,           // e.g. "Google Drive — Engineering Docs"
  visibility: Schema.Literals(["private", "team", "public"]),
  accessMode: Schema.Literals(["read_only", "approval_gated_write", "read_write"]),
  enabled: Schema.Boolean,
  resourceFilterJson: Schema.String,    // Validated JSON matching provider filter schema (e.g. GoogleDriveResourceFilter)
  createdByAccountId: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
// Indexes: by_mountId, by_target (targetScope, targetId, updatedMs), by_connectionId (connectionId), by_target_visibility (targetScope, targetId, visibility)
```

### 5.3 `projectConnectorOverrides` Table

Allows a specific project inside a team to disable (or narrow) an inherited team mount without affecting sibling projects:

```ts
// apps/web/confect/tables/projectConnectorOverrides.ts
Schema.Struct({
  projectId: Schema.String,
  teamMountId: Schema.String,
  enabled: Schema.Boolean,
  updatedByAccountId: Schema.String,
  updatedMs: Schema.Number
})
// Indexes: by_project (projectId), by_project_mount (projectId, teamMountId)
```

### 5.4 Backward Compatibility
- Existing `projectConnectors` rows continue to load and are migrated lazily or via a one-time backfill into `connectorMounts` (`targetScope: "project"`).
- Existing `mcpCredentials` remote MCP connectors continue to work untouched and appear alongside first-party OAuth mounts in the resolved connector list.

---

## 6. Unified UI Specification (Desktop, Web, iOS, Android)

All UI components live in `packages/ui/src/workbench/` (`@openagentsinc/ui`) and are consumed by `apps/web/src/client/`, which automatically powers:
- **Web** (`apps/web/`)
- **Desktop** (`apps/desktop/` — Electron wrapping `apps/web/dist/app`)
- **iOS** (`apps/ios/` — `WKWebView` wrapping `apps/web` mobile build)
- **Android** (`apps/android/` — `WebView` wrapping `apps/web` mobile build)

### 6.1 Shared Components in `@openagentsinc/ui`

1. **`ScopedConnectorsPanel`** (evolved from `packages/ui/src/workbench/ProjectConnectorsPanel.ts`):
   - Accepts `scope: "account" | "team" | "project"`, `scopeId`, `ownMounts`, `inheritedTeamMounts` (when `scope === "project"`), `availableConnections`, `mcpConnectors`, `mcpTools`, `catalog`.
   - **Catalog:** Add `google-drive` to `CONNECTOR_CATALOG` (`category: "Docs & notes"`, `icon: "folder"`, supports 1-click OAuth + folder picker).
   - **Three consistent entry points:**
     - **Settings → Connected Accounts** (`/settings/accounts`): Upgrade `ConnectedConsumerAppsSection.ts` to show **Connect** (not just Disconnect) for `Google Drive / Workspace`, `Slack`, `Notion`, etc., plus a badge showing how many Team/Project mounts use each connection.
     - **Team Page → Connectors tab** (`/teams/:slug?tab=connectors`): Add/manage team-level mounts (e.g., connect Google Drive → pick folder → choose `Team` or `Public (Read-only)` visibility). Shows *"Inherited by N projects in this team"*.
     - **Project Page → Connectors tab** (`/projects/:id?tab=connectors`): Displays:
       - **Inherited from Team** section (read-only mount summary + `Team` / `Public` badge + per-project Enable/Disable toggle).
       - **Project Connectors** section (project-specific mounts + remote MCP connectors + `Discover` catalog).
2. **`ResourcePickerModal`** (new shared component in `packages/ui/src/workbench/ResourcePickerModal.ts`):
   - Generic searchable tree/breadcrumb picker backed by `GET /api/oauth-connections/:connectionId/browse`.
   - For Google Drive: supports switching between **My Drive** and **Shared Drives**, navigating subfolders, searching folders by name, selecting a root folder, toggling `Include subfolders`, choosing `Visibility` (`Private` / `Team` / `Public`), and choosing `Access Mode` (`Read-only` / `Approval-gated write` / `Read & write`).
   - Reusable without redesign for Notion pages/databases, Slack channels, GitHub repos, and Linear teams.

### 6.2 Cross-Platform OAuth Round-Trip

All platforms invoke the same `StartScopedOAuthCommand` (generalizing `StartProjectMcpOAuthCommand` in `apps/web/src/client/commands/SessionCommands.ts`):

| Platform | How Authorize URL Opens | How Callback Returns to App |
| :--- | :--- | :--- |
| **Web** | `window.location.assign(authorizeUrl)` | `GET /api/oauth-connections/callback` redirects directly to `returnTo` (e.g., `/teams/acme?tab=connectors&connected=conn_123&pick_mount=google_drive`). |
| **Desktop (Electron)** | `openDesktopExternalUrl(authorizeUrl)` → `shell.openExternal` | Callback page triggers `openagents://oauth/complete?connectionId=...&returnTo=...` handled by Electron protocol handler ([protocol.ts](file:///Users/christopherdavid/work/openagents/apps/desktop/src/main/windows/protocol.ts)), bringing the window to focus and refreshing queries. Window-focus auto-refresh acts as fallback. |
| **iOS** | `ASWebAuthenticationSession` via `MobileBridgeHost.swift` (with `callbackURLScheme: "openagents"`) | Session completes natively on `openagents://oauth/complete?...`, forwards payload to `WKWebView`, and immediately opens `ResourcePickerModal`. |
| **Android** | Chrome Custom Tabs via `MobileBridgeHost.kt` (`CustomTabsIntent`) | Android App Link / `openagents://oauth/complete` intent returns to `MainActivity.kt` and notifies the WebView. |
| **Universal Fallback** | Manual paste | `POST /api/oauth-connections/complete-url` (same pattern as `/api/mcp/oauth/complete-url`) works in restricted environments. |

---

## 7. Programmatic Control Surface (REST, MCP, CLI)

### 7.1 REST API (`apps/web/src/server/routes/scopedConnectorsRoutes.ts`)

All endpoints enforce session/bearer auth (`Authorization: Bearer <OA_DESKTOP_TOKEN>` or `Cookie: oa_session=...`) and scope RBAC:

| Method & Path | Auth Scope | Purpose |
| :--- | :--- | :--- |
| `GET /api/oauth-connections` | `authenticated` | List non-secret metadata for connections owned by caller (or by `?ownerScope=team&ownerId=...`). |
| `POST /api/oauth-connections/:provider/start` | `authenticated` | Start OAuth 2.1 + PKCE `S256` flow (`ownerScope`, `ownerId`, `accessMode`, `returnTo`). Returns `{ authorizeUrl, state, expiresAtMs }`. |
| `POST /api/oauth-connections/:provider/service-account` | `authenticated` | Headless programmatic registration (e.g., Google Service Account JSON for a team/project). |
| `GET /api/oauth-connections/callback` | OAuth state | Exchange code, encrypt & store tokens in Convex, redirect to `returnTo` or `openagents://oauth/complete`. |
| `POST /api/oauth-connections/complete-url` | `authenticated` | Manual/headless callback completion by passing the callback URL or `{ state, code }`. |
| `DELETE /api/oauth-connections/:connectionId` | Owner / Team Admin | Revoke upstream token, permanently wipe encrypted ciphertext, and disable all dependent `connectorMounts`. |
| `GET /api/oauth-connections/:connectionId/browse` | Connection owner | Browse third-party resources (e.g., Drive folders `?parentId=...&driveId=...&q=...`) for picking mount targets. |
| `GET /api/scopes/:scope/:scopeId/connectors` | Scope reader | List mounts attached directly to `account`, `team`, or `project`. |
| `POST /api/scopes/:scope/:scopeId/connectors` | Scope writer | Create/update a `ConnectorMount` (`connectionId`, `provider`, `alias`, `visibility`, `accessMode`, `resourceFilter`). |
| `PATCH /api/scopes/:scope/:scopeId/connectors/:mountId` | Scope writer | Update `enabled`, `visibility`, `accessMode`, or `resourceFilter`. |
| `DELETE /api/scopes/:scope/:scopeId/connectors/:mountId` | Scope writer | Unmount (does not revoke the underlying `OAuthConnection`). |
| `PUT /api/projects/:id/connector-overrides/:teamMountId` | Project member | Enable/disable an inherited team mount for a single project. |
| `GET /api/projects/:id/effective-connectors` | Project reader / Public | Return the full resolved set (Project + inherited Team + caller's Personal) with live health and tool counts. |

### 7.2 MCP Control Plane Tools

Add management tools to `ProjectsControlPlane.ts` (and standalone `openagents-mcp`) alongside the live `drive_*` data tools from §4.4:
- `list_oauth_connections`
- `start_oauth_connection` (returns URL elicitation for 1-click user auth)
- `browse_oauth_resources` (list Drive folders/Shared Drives programmatically)
- `list_scoped_connectors` (works for `account`, `team`, or `project`, and supports `effective: true` for projects)
- `mount_scoped_connector` (bind a `connectionId` + `resourceFilter` + `visibility` + `accessMode` to an account, team, or project)
- `unmount_scoped_connector`

### 7.3 CLI (`apps/web/scripts/oa-project.mjs`)

Extend `oa-project` with a `connectors` command group (reusing existing `OA_DESKTOP_TOKEN` / `OA_SESSION_COOKIE` / `bridge.env` auth):

```sh
# 1. Authenticate Google Drive (opens browser or prints URL; or use --service-account-file)
oa-project connectors auth google_drive --owner-scope account

# 2. Browse folders to find the target folder ID
oa-project connectors browse <connectionId> --query "Engineering"

# 3. Mount a specific folder to a Team (inherited by all projects in that team)
oa-project connectors mount \
  --scope team --scope-id <teamId-or-slug> \
  --connection <connectionId> \
  --provider google_drive \
  --alias eng-docs \
  --folder-id 1AbC...xyz \
  --visibility team \
  --access-mode read_write \
  --sync-mode bidirectional

# 4. Inspect effective connectors on any project in that team
oa-project connectors list --project <projectId> --effective

# 5. Disable an inherited team mount for one specific project
oa-project connectors override --project <projectId> --mount <teamMountId> --disable
```

---

## 8. Security & Governance Invariants

1. **Zero Token Leakage:** No public DTO, Convex query, HTTP error, or agent tool output ever contains `accessToken`, `refreshToken`, `tokenEnc`, `codeVerifier`, or service-account private keys.
2. **Strict Scope & RBAC Enforcement:**
   - Only `team` `owner` or `admin` (or members if `team.settings.allowMemberConnectors` is enabled) can create/modify `team` mounts.
   - Only `team` `owner` or `admin` can set `visibility: "public"` on a team mount; only project owners/team admins can set `visibility: "public"` on a project mount.
   - A user can only mount an `account`-owned `OAuthConnection` that belongs to them (`connection.ownerId === caller.accountId`).
3. **Revocation Cascade:** Deleting/revoking an `OAuthConnection` immediately wipes `tokenEnc`, marks `status = "revoked"`, invalidates all pending approval tokens, and sets `enabled = false` on every `ConnectorMount` referencing that `connectionId`.
4. **Folder Jail & Anti-SSRF:** Every Google Drive read/search/write call verifies ancestry against `rootFolderId` before returning data. All outbound Google API calls use hardcoded `https://www.googleapis.com/...` origins.
5. **Audit Trail:** Every mount creation, visibility change (especially promotion to `public`), revocation, and write-tool invocation records an entry in `projectActivity` / team audit logs with `actorAccountId`, `mountId`, and timestamp.

---

## 9. Phased Implementation Plan & Verification Criteria

### Phase 1 — Persistent OAuth Vault & Scoped Mounts
- Add `oauthConnections`, `connectorMounts`, and `projectConnectorOverrides` Confect tables + internal Convex mutations/queries.
- Migrate `ConsumerOAuthService` to Convex persistence (retiring the in-memory `Map` in production).
- Implement `ScopedConnectorService` (resolution + inheritance + visibility filtering + RBAC) and `scopedConnectorsRoutes.ts`.
- **Verify:** Restart server process and confirm OAuth connections and team/project mounts survive; unit & contract tests cover cross-account AAD rejection, RBAC, revocation cascade, and `public` read-only enforcement.

### Phase 2 — Google Drive v3 Adapter, Folder Jail & Live MCP Tools
- Implement `GoogleDriveAdapter.ts` (list, search, metadata, read/export Google Docs/Sheets/Slides, approval-gated write, Shared Drive support) with strict `isDescendantOf(fileId, rootFolderId)` jail verification.
- Register `drive_*` tools and `mount_scoped_connector` / `browse_oauth_resources` tools in `ProjectsControlPlane.ts` and `McpGateway`.
- **Verify:** Live E2E test against a real Google Drive test folder confirms reading files inside the mounted folder succeeds, reading a sibling file outside the folder fails closed with `403 forbidden_outside_mount`, and a mount on Team `T` is immediately usable from two different Projects `P1` and `P2` in `T`.

### Phase 3 — Unified UI (Web, Desktop, iOS, Android)
- Add `google-drive` to `CONNECTOR_CATALOG`, build `ResourcePickerModal` and evolve `ProjectConnectorsPanel` → `ScopedConnectorsPanel` in `packages/ui/src/workbench/`.
- Wire into Settings → Connected Accounts (adding 1-click **Connect**), Team Page → Connectors tab, and Project Page → Connectors tab (with **Inherited from Team** section + per-project toggle).
- Wire `openagents://oauth/complete` return handling in Electron Desktop (`protocol.ts`), iOS (`MobileBridgeHost.swift` / `ASWebAuthenticationSession`), and Android (`MainActivity.kt` / Custom Tabs).
- **Verify:** Real E2E flow in Web, packaged Electron Desktop, iOS, and Android: connect Google Drive → pick folder → mount to Team → open Project in Team → confirm inherited mount appears and agent turn reads a real document from the folder.

### Phase 4 — Programmatic CLI, Public Mounts & Provider Expansion
- Add `oa-project connectors` subcommands (`auth`, `browse`, `mount`, `list`, `override`, `unmount`) + service-account support.
- Enable `visibility: "public"` read-only Drive mounts on public teams/projects with caching and rate limiting.
- Reuse the exact same `ConnectorMount` + `ResourcePickerModal` pattern for Slack channels, Notion databases/pages, Linear teams, and GitHub repositories.
