# Inline Connector Action Cards (`ConnectorActionCard`)

## Problem

When an agent hits a connector auth or setup blocker during a chat turn (for example, an expired Google Drive OAuth refresh token `HTTP 400 invalid_grant`, a disconnected Slack/Notion/GitHub/Linear/Figma/Jira account, a disabled mount, or a read-only mount needing write access), telling the user in plain prose to "go to Settings and reconnect Google Drive" creates unnecessary navigation friction and breaks flow.

## Product Contract

Whenever a chat message requires connector action, OpenAgents renders an inline **`ConnectorActionCard`** directly inside the assistant message row across all transcript surfaces (`/chat/:id`, `/projects/:id` Coordinator, project thread panes, Desktop, and Mobile).

### Visual & Interaction Spec (Darklit `@openagentsinc/ui`)

Each inline card uses monochrome Darklit `@openagentsinc/ui` primitives (`Card`, `Button`, `ButtonLink`, `Icon`, `Alert`, `StatusDot`) with zero raw HTML buttons/links:

- **Header:**
  - Status dot (`error` for expired/revoked auth, `waiting_approval` for connect/setup needed, `ready` once reconnected)
  - Provider + action title (e.g. `Reconnect Google Drive`, `Connect Notion`, `Enable Google Drive mount`)
  - Compact status label (`Auth expired`, `Not connected`, `Action needed`, or `Connected`)
- **Context line:**
  - Concise summary of the blocker (e.g. `OAuth token refresh failed for Google Drive (HTTP 400)`)
  - Optional metadata chips when known: mount alias/ID (`Cakbam · mnt_72462c7412f5fac6313a`) and account hint (`chris@openagents.com`)
- **Action row:**
  1. **Primary 1-click OAuth button** (when provider supports built-in OAuth, e.g. `google_drive`, `google_workspace`, `slack`, `notion`, `github`, `linear`, `figma`, `jira`):
     - Label: `Reconnect <Provider>` or `Connect <Provider>`
     - Calls `POST /api/oauth-connections/:provider/start` via `uiFetch` with `{ ownerScope: "account", accessMode, accountHint, returnTo: <current path> }`.
     - Shows inline loading state while starting and navigates straight to the provider's OAuth authorize URL.
     - Upon return (`?connected_provider=<provider>&connected_connection=<connId>`), the card automatically switches to a `Connected` confirmation state.
     - On error (e.g. unconfigured client or network error), renders an inline `Alert` inside the card without breaking the transcript.
  2. **Secondary destination button (`ButtonLink`)**:
     - Label: `Open Connectors` (with `arrow-up-right` icon)
     - Href: `/teams?tab=connectors` (deep-links straight to the Connectors management surface)
     - Path hint shown alongside: `Teams → Connectors` (or `Project → Settings → Connectors` when project-scoped)

### Extraction Sources (`@openagentsinc/shared/connector-chat-extract.ts`)

`extractMessageConnectorActions(msg, options)` extracts deduplicated `ConnectorActionCardData` items from a `ChatMessage` in priority order:

1. **Explicit fenced directive blocks (`oa-connector-action`)** in assistant markdown:
   ````markdown
   ```oa-connector-action
   {
     "provider": "google_drive",
     "action": "reconnect",
     "detail": "OAuth token refresh failed (HTTP 400).",
     "mountId": "mnt_72462c7412f5fac6313a",
     "mountLabel": "Cakbam",
     "accountHint": "chris@openagents.com"
   }
   ```
   ````
   Directive blocks are stripped from `textWithoutBlocks` so raw JSON never clutters chat prose.
2. **Structured tool / activity outputs (`msg.tools`, `msg.activity`):**
   Detects `ScopedConnectorError` payloads and output strings (`oauth_exchange_failed`, `not_connected`, `read_only_mount`, `OAuth token refresh failed for <Provider>`, `Connection "..." is not connected`, `Connector mount "..." not found or disabled`).
3. **Assistant prose fallback detection:**
   Detects concrete connector auth/reconnect blockers mentioned in assistant responses (including existing historical chats) when both a known connector provider and an explicit auth/reconnect cue are present (`OAuth token refresh failed`, `Reconnect <Provider>`, `Connect <Provider>` + OAuth/auth/expired/401/400/mount context), extracting optional `mnt_...` mount IDs, mount labels, and email hints while avoiding false positives on casual mentions.

### In-Place Mount Healing on Reconnect

Paired with `ScopedConnectorService` (`0a2e199d74`):
- `startOAuth` sends `include_granted_scopes=false` for Google Drive / Google Workspace so Drive tokens never inherit `cloud-platform` (preventing Google Workspace GCP RAPT expiry).
- `completeOAuth` reuses the existing `connectionId` for matching `(ownerScope, ownerId, provider, accountLabel)`, so clicking **Reconnect Google Drive** inline in chat immediately heals existing team/project mounts (`mnt_...`) in place and returns the user directly to the same chat.
