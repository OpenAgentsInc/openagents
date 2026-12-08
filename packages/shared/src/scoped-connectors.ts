import { Schema } from "effect"

/**
 * Unified Scoped Third-Party OAuth Connections & Resource Mounts (#scoped-oauth-connectors).
 *
 * Security & Governance Invariants:
 *  - ZERO access tokens, refresh tokens, PKCE verifiers, service account keys, or ciphertexts
 *    ever appear on public DTOs (`OAuthConnectionPublicRecord`, `ConnectorMountRecord`).
 *  - Every `visibility: "public"` mount MUST be `accessMode: "read_only"` and explicitly
 *    resource-jailed (for Google Drive, a concrete `rootFolderId` != "root" is required).
 *  - Every `visibility: "private"` mount is strictly visible/invocable by `createdByAccountId`.
 */

export const ConnectorScope = Schema.Literals(["account", "team", "project"])
export type ConnectorScope = typeof ConnectorScope.Type

export const ConnectorVisibility = Schema.Literals(["private", "team", "public"])
export type ConnectorVisibility = typeof ConnectorVisibility.Type

export const ConnectorAccessMode = Schema.Literals([
  "read_only",
  "approval_gated_write",
  "read_write"
])
export type ConnectorAccessMode = typeof ConnectorAccessMode.Type

export const ConnectorSyncMode = Schema.Literals([
  "bidirectional",
  "pull_only",
  "mcp_only"
])
export type ConnectorSyncMode = typeof ConnectorSyncMode.Type

export const OAuthConnectionAuthKind = Schema.Literals([
  "oauth2_pkce",
  "bearer",
  "service_account"
])
export type OAuthConnectionAuthKind = typeof OAuthConnectionAuthKind.Type

export const OAuthConnectionStatus = Schema.Literals([
  "connected",
  "pending",
  "expired",
  "revoked",
  "error"
])
export type OAuthConnectionStatus = typeof OAuthConnectionStatus.Type

export const ScopedOAuthProviderKind = Schema.Literals([
  "google_drive",
  "google_workspace",
  "dropbox",
  "slack",
  "notion",
  "github",
  "linear",
  "figma",
  "jira",
  "custom_mcp"
])
export type ScopedOAuthProviderKind = typeof ScopedOAuthProviderKind.Type

export const SCOPED_OAUTH_PROVIDER_KINDS: ReadonlyArray<ScopedOAuthProviderKind> = [
  "google_drive",
  "google_workspace",
  "dropbox",
  "slack",
  "notion",
  "github",
  "linear",
  "figma",
  "jira",
  "custom_mcp"
]

export const isScopedOAuthProviderKind = (value: string): value is ScopedOAuthProviderKind =>
  (SCOPED_OAUTH_PROVIDER_KINDS as ReadonlyArray<string>).includes(value)

export interface ScopedOAuthProviderDescriptor {
  readonly provider: ScopedOAuthProviderKind
  readonly displayName: string
  readonly shortLabel: string
  readonly capabilitiesLabel: string
  readonly authorizeEndpoint: string
  readonly tokenEndpoint: string
  readonly revokeEndpoint: string
  readonly readOnlyScopes: ReadonlyArray<string>
  readonly readWriteScopes: ReadonlyArray<string>
  readonly supportsPkceS256: boolean
  readonly supportsResourcePicker: boolean
  readonly supportsServiceAccount: boolean
}

export const SCOPED_OAUTH_PROVIDERS: Readonly<
  Record<ScopedOAuthProviderKind, ScopedOAuthProviderDescriptor>
> = {
  google_drive: {
    provider: "google_drive",
    displayName: "Google Drive",
    shortLabel: "Google Drive",
    capabilitiesLabel: "Folders · Docs · Sheets · Files (Read & Write + Sync)",
    authorizeEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    revokeEndpoint: "https://oauth2.googleapis.com/revoke",
    readOnlyScopes: [
      "https://www.googleapis.com/auth/drive.readonly",
      "openid",
      "email"
    ],
    readWriteScopes: [
      "https://www.googleapis.com/auth/drive",
      "openid",
      "email"
    ],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: true
  },
  google_workspace: {
    provider: "google_workspace",
    displayName: "Google Workspace (Drive · Gmail · Calendar)",
    shortLabel: "Google Workspace",
    capabilitiesLabel: "Drive · Gmail · Calendar",
    authorizeEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
    revokeEndpoint: "https://oauth2.googleapis.com/revoke",
    readOnlyScopes: [
      "https://www.googleapis.com/auth/drive.readonly",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/calendar.readonly",
      "openid",
      "email"
    ],
    readWriteScopes: [
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/calendar.events",
      "openid",
      "email"
    ],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  dropbox: {
    provider: "dropbox",
    displayName: "Dropbox",
    shortLabel: "Dropbox",
    capabilitiesLabel: "Shared Folders · Docs · Files (Read & Write + Sync)",
    authorizeEndpoint: "https://www.dropbox.com/oauth2/authorize",
    tokenEndpoint: "https://api.dropboxapi.com/oauth2/token",
    revokeEndpoint: "https://api.dropboxapi.com/2/auth/token/revoke",
    readOnlyScopes: ["files.metadata.read", "files.content.read", "account_info.read"],
    readWriteScopes: [
      "files.metadata.read",
      "files.content.read",
      "files.content.write",
      "account_info.read"
    ],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  slack: {
    provider: "slack",
    displayName: "Slack",
    shortLabel: "Slack",
    capabilitiesLabel: "Channels · Messages",
    authorizeEndpoint: "https://slack.com/oauth/v2/authorize",
    tokenEndpoint: "https://slack.com/api/oauth.v2.access",
    revokeEndpoint: "https://slack.com/api/auth.revoke",
    readOnlyScopes: ["channels:read", "channels:history", "im:read", "users:read"],
    readWriteScopes: ["channels:read", "channels:history", "chat:write", "im:read", "users:read"],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  notion: {
    provider: "notion",
    displayName: "Notion",
    shortLabel: "Notion",
    capabilitiesLabel: "Pages · Databases",
    authorizeEndpoint: "https://api.notion.com/v1/oauth/authorize",
    tokenEndpoint: "https://api.notion.com/v1/oauth/token",
    revokeEndpoint: "https://api.notion.com/v1/oauth/revoke",
    readOnlyScopes: ["read_content"],
    readWriteScopes: ["read_content", "update_content", "insert_content"],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  github: {
    provider: "github",
    displayName: "GitHub",
    shortLabel: "GitHub",
    capabilitiesLabel: "Repositories · Issues · PRs",
    authorizeEndpoint: "https://github.com/login/oauth/authorize",
    tokenEndpoint: "https://github.com/login/oauth/access_token",
    revokeEndpoint: "https://api.github.com/applications/revoke",
    readOnlyScopes: ["read:user", "repo"],
    readWriteScopes: ["read:user", "repo"],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  linear: {
    provider: "linear",
    displayName: "Linear",
    shortLabel: "Linear",
    capabilitiesLabel: "Teams · Issues · Projects",
    authorizeEndpoint: "https://linear.app/oauth/authorize",
    tokenEndpoint: "https://api.linear.app/oauth/token",
    revokeEndpoint: "https://api.linear.app/oauth/revoke",
    readOnlyScopes: ["read"],
    readWriteScopes: ["read", "write"],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  figma: {
    provider: "figma",
    displayName: "Figma",
    shortLabel: "Figma",
    capabilitiesLabel: "Files · Projects · Comments",
    authorizeEndpoint: "https://www.figma.com/oauth",
    tokenEndpoint: "https://api.figma.com/v1/oauth/token",
    revokeEndpoint: "https://api.figma.com/v1/oauth/revoke",
    readOnlyScopes: ["file_read"],
    readWriteScopes: ["file_read", "file_comments:write"],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  jira: {
    provider: "jira",
    displayName: "Jira",
    shortLabel: "Jira",
    capabilitiesLabel: "Projects · Issues",
    authorizeEndpoint: "https://auth.atlassian.com/authorize",
    tokenEndpoint: "https://auth.atlassian.com/oauth/token",
    revokeEndpoint: "https://auth.atlassian.com/oauth/revoke",
    readOnlyScopes: ["read:jira-work"],
    readWriteScopes: ["read:jira-work", "write:jira-work"],
    supportsPkceS256: true,
    supportsResourcePicker: true,
    supportsServiceAccount: false
  },
  custom_mcp: {
    provider: "custom_mcp",
    displayName: "Custom MCP Server",
    shortLabel: "Custom MCP",
    capabilitiesLabel: "Remote MCP Tools",
    authorizeEndpoint: "",
    tokenEndpoint: "",
    revokeEndpoint: "",
    readOnlyScopes: [],
    readWriteScopes: [],
    supportsPkceS256: true,
    supportsResourcePicker: false,
    supportsServiceAccount: false
  }
}

export const defaultScopesForProvider = (
  provider: ScopedOAuthProviderKind,
  accessMode: ConnectorAccessMode = "read_write"
): ReadonlyArray<string> => {
  const desc = SCOPED_OAUTH_PROVIDERS[provider]
  return accessMode === "read_only" ? desc.readOnlyScopes : desc.readWriteScopes
}

/**
 * Strictly non-secret metadata for an OAuth connection.
 * NEVER contains accessToken, refreshToken, tokenEnc, or private keys.
 */
export const OAuthConnectionPublicRecord = Schema.Struct({
  connectionId: Schema.String,
  ownerScope: ConnectorScope,
  ownerId: Schema.String,
  createdByAccountId: Schema.String,
  provider: ScopedOAuthProviderKind,
  authKind: OAuthConnectionAuthKind,
  displayName: Schema.String,
  accountLabel: Schema.String,
  grantedScopes: Schema.Array(Schema.String),
  status: OAuthConnectionStatus,
  connectedMs: Schema.Number,
  expiresAtMs: Schema.NullOr(Schema.Number),
  mountCount: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String)
})
export type OAuthConnectionPublicRecord = typeof OAuthConnectionPublicRecord.Type

export const GoogleDriveResourceFilter = Schema.Struct({
  kind: Schema.Literal("google_drive"),
  rootFolderId: Schema.String,
  rootFolderName: Schema.String,
  driveId: Schema.optional(Schema.String),
  includeSubfolders: Schema.Boolean,
  syncMode: ConnectorSyncMode,
  allowedMimeTypes: Schema.optional(Schema.Array(Schema.String)),
  maxFileBytes: Schema.optional(Schema.Number)
})
export type GoogleDriveResourceFilter = typeof GoogleDriveResourceFilter.Type

export const DropboxResourceFilter = Schema.Struct({
  kind: Schema.Literal("dropbox"),
  rootPath: Schema.String,
  rootFolderName: Schema.String,
  includeSubfolders: Schema.Boolean,
  syncMode: ConnectorSyncMode,
  maxFileBytes: Schema.optional(Schema.Number)
})
export type DropboxResourceFilter = typeof DropboxResourceFilter.Type

export const RoleToolAllowlist = Schema.Record(Schema.String, Schema.Array(Schema.String))
export type RoleToolAllowlist = typeof RoleToolAllowlist.Type

export const GenericResourceFilter = Schema.Struct({
  kind: Schema.Literal("generic"),
  resourceId: Schema.optional(Schema.String),
  resourceName: Schema.optional(Schema.String),
  includeChildren: Schema.optional(Schema.Boolean),
  roleToolAllowlist: Schema.optional(RoleToolAllowlist)
})
export type GenericResourceFilter = typeof GenericResourceFilter.Type

export const ConnectorResourceFilter = Schema.Union([
  GoogleDriveResourceFilter,
  DropboxResourceFilter,
  GenericResourceFilter
])
export type ConnectorResourceFilter = typeof ConnectorResourceFilter.Type

export const ConnectorSyncStatus = Schema.Literals([
  "idle",
  "syncing",
  "synced",
  "error"
])
export type ConnectorSyncStatus = typeof ConnectorSyncStatus.Type

export const ConnectorMountRecord = Schema.Struct({
  mountId: Schema.String,
  targetScope: ConnectorScope,
  targetId: Schema.String,
  connectionId: Schema.String,
  provider: ScopedOAuthProviderKind,
  alias: Schema.String,
  displayName: Schema.String,
  visibility: ConnectorVisibility,
  accessMode: ConnectorAccessMode,
  enabled: Schema.Boolean,
  liveToolsMounted: Schema.Boolean,
  resourceFilter: ConnectorResourceFilter,
  syncStatus: Schema.optional(ConnectorSyncStatus),
  lastSyncedMs: Schema.optional(Schema.Number),
  syncedFileCount: Schema.optional(Schema.Number),
  syncError: Schema.optional(Schema.String),
  inheritedFromTeamId: Schema.optional(Schema.String),
  inheritedFromTeamName: Schema.optional(Schema.String),
  overriddenDisabled: Schema.optional(Schema.Boolean),
  accountLabel: Schema.optional(Schema.String),
  connectionStatus: Schema.optional(OAuthConnectionStatus),
  createdByAccountId: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})
export type ConnectorMountRecord = typeof ConnectorMountRecord.Type

export const BrowsableResourceKind = Schema.Literals([
  "folder",
  "drive",
  "file",
  "channel",
  "database",
  "repo"
])
export type BrowsableResourceKind = typeof BrowsableResourceKind.Type

export const BrowsableResourceItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: BrowsableResourceKind,
  parentId: Schema.optional(Schema.String),
  driveId: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  modifiedTime: Schema.optional(Schema.String),
  webViewLink: Schema.optional(Schema.String),
  hasChildren: Schema.Boolean
})
export type BrowsableResourceItem = typeof BrowsableResourceItem.Type

export const DriveFileSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  size: Schema.optional(Schema.Number),
  modifiedTime: Schema.optional(Schema.String),
  md5Checksum: Schema.optional(Schema.String),
  webViewLink: Schema.optional(Schema.String),
  parents: Schema.Array(Schema.String),
  driveId: Schema.optional(Schema.String),
  trashed: Schema.optional(Schema.Boolean),
  isFolder: Schema.Boolean
})
export type DriveFileSummary = typeof DriveFileSummary.Type

export const DriveSyncSummary = Schema.Struct({
  mountId: Schema.String,
  syncedCount: Schema.Number,
  addedCount: Schema.Number,
  updatedCount: Schema.Number,
  removedCount: Schema.Number,
  syncedAtMs: Schema.Number,
  cursor: Schema.optional(Schema.String)
})
export type DriveSyncSummary = typeof DriveSyncSummary.Type

// ---- Request / Response Schemas ----

export const StartScopedOAuthRequest = Schema.Struct({
  ownerScope: Schema.optional(ConnectorScope),
  ownerId: Schema.optional(Schema.String),
  accessMode: Schema.optional(ConnectorAccessMode),
  scopes: Schema.optional(Schema.Array(Schema.String)),
  returnTo: Schema.optional(Schema.String),
  redirectUri: Schema.optional(Schema.String),
  accountHint: Schema.optional(Schema.String)
})
export type StartScopedOAuthRequest = typeof StartScopedOAuthRequest.Type

export const CompleteScopedOAuthRequest = Schema.Struct({
  state: Schema.String,
  code: Schema.String
})
export type CompleteScopedOAuthRequest = typeof CompleteScopedOAuthRequest.Type

export const CompleteScopedOAuthUrlRequest = Schema.Struct({
  callbackUrl: Schema.String
})
export type CompleteScopedOAuthUrlRequest = typeof CompleteScopedOAuthUrlRequest.Type

export const RegisterServiceAccountRequest = Schema.Struct({
  ownerScope: ConnectorScope,
  ownerId: Schema.String,
  displayName: Schema.optional(Schema.String),
  accountLabel: Schema.optional(Schema.String),
  serviceAccountJson: Schema.String,
  accessMode: Schema.optional(ConnectorAccessMode)
})
export type RegisterServiceAccountRequest = typeof RegisterServiceAccountRequest.Type

export const UpsertConnectorMountRequest = Schema.Struct({
  mountId: Schema.optional(Schema.String),
  connectionId: Schema.String,
  provider: ScopedOAuthProviderKind,
  alias: Schema.String,
  displayName: Schema.optional(Schema.String),
  visibility: Schema.optional(ConnectorVisibility),
  accessMode: Schema.optional(ConnectorAccessMode),
  enabled: Schema.optional(Schema.Boolean),
  resourceFilter: ConnectorResourceFilter
})
export type UpsertConnectorMountRequest = typeof UpsertConnectorMountRequest.Type

export const PatchConnectorMountRequest = Schema.Struct({
  alias: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  visibility: Schema.optional(ConnectorVisibility),
  accessMode: Schema.optional(ConnectorAccessMode),
  enabled: Schema.optional(Schema.Boolean),
  resourceFilter: Schema.optional(ConnectorResourceFilter)
})
export type PatchConnectorMountRequest = typeof PatchConnectorMountRequest.Type

export const SetProjectConnectorOverrideRequest = Schema.Struct({
  enabled: Schema.Boolean
})
export type SetProjectConnectorOverrideRequest = typeof SetProjectConnectorOverrideRequest.Type

export const EffectiveProjectConnectorsResponse = Schema.Struct({
  projectId: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  projectMounts: Schema.Array(ConnectorMountRecord),
  inheritedTeamMounts: Schema.Array(ConnectorMountRecord),
  personalMounts: Schema.Array(ConnectorMountRecord),
  effectiveMounts: Schema.Array(ConnectorMountRecord)
})
export type EffectiveProjectConnectorsResponse = typeof EffectiveProjectConnectorsResponse.Type

// ---- Pure Policy Validation Helpers ----

export interface MountPolicyValidationResult {
  readonly ok: boolean
  readonly error?: string | undefined
}

/**
 * Enforces the hard visibility & resource-jail invariants:
 *  1. `visibility: "public"` MUST have `accessMode === "read_only"`.
 *  2. `visibility: "public"` cannot be mounted on `targetScope === "account"`.
 *  3. Google Drive mounts on `team` or `public` MUST specify an explicit `rootFolderId`
 *     (never empty and never `"root"` for `public` mounts).
 *  4. `visibility: "team"` requires `targetScope !== "account"`.
 */
export const validateConnectorMountPolicy = (input: {
  readonly targetScope: ConnectorScope
  readonly visibility: ConnectorVisibility
  readonly accessMode: ConnectorAccessMode
  readonly resourceFilter: ConnectorResourceFilter
}): MountPolicyValidationResult => {
  if (input.visibility === "public") {
    if (input.targetScope === "account") {
      return {
        ok: false,
        error: "Public connector mounts must belong to a public team or public project, not a personal account."
      }
    }
    if (input.accessMode !== "read_only") {
      return {
        ok: false,
        error: "Public connector mounts MUST use read_only accessMode."
      }
    }
  }
  if (input.visibility === "team" && input.targetScope === "account") {
    return {
      ok: false,
      error: "Team visibility is only valid for team or project mounts."
    }
  }
  if (input.resourceFilter.kind === "google_drive") {
    const folderId = input.resourceFilter.rootFolderId.trim()
    if (folderId.length === 0) {
      return {
        ok: false,
        error: "Google Drive mounts require a rootFolderId."
      }
    }
    if (
      (input.visibility === "public" || input.targetScope === "team") &&
      folderId.toLowerCase() === "root"
    ) {
      return {
        ok: false,
        error:
          "Team and public Google Drive mounts must target a specific folder ID rather than the entire Drive root."
      }
    }
  }
  return { ok: true }
}

export const defaultVisibilityForScope = (scope: ConnectorScope): ConnectorVisibility =>
  scope === "account" ? "private" : "team"

export const defaultAccessModeForVisibility = (
  visibility: ConnectorVisibility
): ConnectorAccessMode => (visibility === "public" ? "read_only" : "read_write")

export const sanitizeMountAlias = (raw: string, fallback = "connector"): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : fallback
}

export const parseToolPatternList = (raw: string): ReadonlyArray<string> =>
  raw
    .split(/[,\n]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)

export const matchesToolPattern = (toolName: string, pattern: string): boolean => {
  const normTool = toolName.trim().toLowerCase()
  const normPat = pattern.trim().toLowerCase()
  if (normTool.length === 0 || normPat.length === 0) return false
  if (normPat === "*") return true
  if (normPat.startsWith("*") && normPat.endsWith("*") && normPat.length > 2) {
    return normTool.includes(normPat.slice(1, -1))
  }
  if (normPat.endsWith("*")) {
    return normTool.startsWith(normPat.slice(0, -1))
  }
  if (normPat.startsWith("*")) {
    return normTool.endsWith(normPat.slice(1))
  }
  return normTool === normPat
}

export interface RoleToolAccessDecision {
  readonly allowed: boolean
  readonly reason?: string | undefined
}

/**
 * Evaluates a per-role tool allowlist (`Record<role, string[]>`) for custom MCP mounts.
 *
 * Rules:
 *  - Empty / undefined allowlist permits all tools.
 *  - `"owner"` and `"admin"` are permitted unless explicitly restricted under their own role key.
 *  - Non-admin roles (e.g. `"member"`, `"viewer"`, `"sales"`) use `allowlist[role]`, falling back
 *    to `allowlist["member"]` then `allowlist["*"]`.
 *  - Patterns prefixed with `!` deny matching tools (evaluated first).
 *  - Positive patterns (`exact`, `prefix*`, `*suffix`, `*`) form an explicit allowlist when present.
 */
export const isToolAllowedForMemberRole = (
  allowlist: Readonly<Record<string, ReadonlyArray<string>>> | undefined,
  memberRole: string | undefined,
  toolName: string
): RoleToolAccessDecision => {
  if (!allowlist) return { allowed: true }
  const normalizedEntries = Object.entries(allowlist).reduce<Record<string, ReadonlyArray<string>>>(
    (acc, [k, v]) => {
      const key = k.trim().toLowerCase()
      if (key.length > 0 && Array.isArray(v)) {
        acc[key] = v.map((p) => String(p).trim()).filter((p) => p.length > 0)
      }
      return acc
    },
    {}
  )
  if (Object.keys(normalizedEntries).length === 0) return { allowed: true }

  const role = (memberRole ?? "member").trim().toLowerCase() || "member"
  const isPrivileged = role === "owner" || role === "admin"
  const patterns =
    normalizedEntries[role] ??
    (isPrivileged ? undefined : (normalizedEntries["member"] ?? normalizedEntries["*"]))

  if (!patterns || patterns.length === 0) {
    return { allowed: true }
  }

  const denyPatterns: Array<string> = []
  const allowPatterns: Array<string> = []
  for (const pat of patterns) {
    if (pat.startsWith("!")) {
      const stripped = pat.slice(1).trim()
      if (stripped.length > 0) denyPatterns.push(stripped)
    } else {
      allowPatterns.push(pat)
    }
  }

  for (const deny of denyPatterns) {
    if (matchesToolPattern(toolName, deny)) {
      return {
        allowed: false,
        reason: `Tool "${toolName}" is denied for role "${role}" by rule "!${deny}".`
      }
    }
  }

  if (allowPatterns.length > 0) {
    const matched = allowPatterns.some((allow) => matchesToolPattern(toolName, allow))
    if (!matched) {
      return {
        allowed: false,
        reason: `Tool "${toolName}" is not permitted for role "${role}".`
      }
    }
  }

  return { allowed: true }
}
