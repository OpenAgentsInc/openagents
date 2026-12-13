import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  ConnectorAccessMode,
  ConnectorScope,
  type ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import type { IconName } from "@openagentsinc/ui"
import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"

export const OpenApiAuthType = Schema.Literals([
  "none",
  "bearer",
  "api_key_header",
  "api_key_query",
  "basic"
])
export type OpenApiAuthType = typeof OpenApiAuthType.Type

export const TeamSummaryOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})

export const ProjectSummaryOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String))
})

export const SettingsConnectorsPanelProps = Schema.Struct({
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  teams: Schema.Array(TeamSummaryOption),
  projects: Schema.Array(ProjectSummaryOption),
  githubConnected: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String)
})
export type SettingsConnectorsPanelProps = typeof SettingsConnectorsPanelProps.Type

export const LiveOAuthConnection = Schema.Struct({
  connectionId: Schema.String,
  provider: Schema.String,
  displayName: Schema.String,
  accountLabel: Schema.optional(Schema.String),
  status: Schema.String,
  ownerScope: Schema.String,
  ownerId: Schema.String
})
export type LiveOAuthConnection = typeof LiveOAuthConnection.Type

export const LiveConnectorMount = Schema.Struct({
  mountId: Schema.String,
  connectionId: Schema.String,
  provider: Schema.String,
  displayName: Schema.String,
  targetScope: Schema.String,
  targetId: Schema.String,
  visibility: Schema.String,
  accessMode: ConnectorAccessMode,
  enabled: Schema.Boolean
})
export type LiveConnectorMount = typeof LiveConnectorMount.Type

export const LiveOpenApiConnector = Schema.Struct({
  mountId: Schema.String,
  connectionId: Schema.String,
  alias: Schema.String,
  displayName: Schema.String,
  targetScope: ConnectorScope,
  targetId: Schema.String,
  visibility: Schema.String,
  accessMode: ConnectorAccessMode,
  enabled: Schema.Boolean,
  baseUrl: Schema.String,
  authType: OpenApiAuthType,
  hasCredential: Schema.Boolean,
  toolCount: Schema.Number
})
export type LiveOpenApiConnector = typeof LiveOpenApiConnector.Type

export const SettingsConnectorsModel = Schema.Struct({
  scope: ConnectorScope,
  selectedTeamId: Schema.NullOr(Schema.String),
  selectedProjectId: Schema.NullOr(Schema.String),
  loadedKey: Schema.NullOr(Schema.String),
  refreshTick: Schema.Number,
  loading: Schema.Boolean,
  fetchedTeams: Schema.Array(TeamSummaryOption),
  fetchedProjects: Schema.Array(ProjectSummaryOption),
  connections: Schema.Array(LiveOAuthConnection),
  mounts: Schema.Array(LiveConnectorMount),
  openApiConnectors: Schema.Array(LiveOpenApiConnector),
  busyProvider: Schema.NullOr(Schema.String),
  busyMountId: Schema.NullOr(Schema.String),
  authorizeUrl: Schema.NullOr(Schema.String),
  authorizeProvider: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  formOpen: Schema.Boolean,
  submittingForm: Schema.Boolean,
  aliasDraft: Schema.String,
  specDraft: Schema.String,
  accessModeDraft: ConnectorAccessMode,
  authTypeDraft: OpenApiAuthType,
  headerNameDraft: Schema.String,
  queryParamDraft: Schema.String,
  tokenDraft: Schema.String,
  usernameDraft: Schema.String,
  passwordDraft: Schema.String,
  githubConnectedOverride: Schema.NullOr(Schema.Boolean),
  githubLoginOverride: Schema.NullOr(Schema.String),
  githubToolsCount: Schema.Number,
  githubFormOpen: Schema.Boolean,
  githubTokenDraft: Schema.String,
  savingGithubToken: Schema.Boolean,
  disconnectingGithub: Schema.Boolean
})
export type SettingsConnectorsModel = typeof SettingsConnectorsModel.Type

export const SettingsConnectorsMessage = UiSchema.TaggedEnum({
  RequestedLoad: { key: Schema.String },
  SettledLoad: {
    key: Schema.String,
    teams: Schema.Array(TeamSummaryOption),
    projects: Schema.Array(ProjectSummaryOption),
    connections: Schema.Array(LiveOAuthConnection),
    mounts: Schema.Array(LiveConnectorMount),
    openApiConnectors: Schema.Array(LiveOpenApiConnector),
    githubConnected: Schema.NullOr(Schema.Boolean),
    githubLogin: Schema.NullOr(Schema.String),
    githubToolsCount: Schema.Number,
    error: Schema.NullOr(Schema.String)
  },
  SelectedScope: { scope: ConnectorScope },
  SelectedTeam: { teamId: Schema.String },
  SelectedProject: { projectId: Schema.String },
  ClickedStartOAuth: { provider: Schema.String },
  SettledStartOAuth: {
    provider: Schema.String,
    authorizeUrl: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  ClickedDisconnectOAuth: { connectionId: Schema.String },
  ClickedRemoveOpenApi: { mountId: Schema.String },
  ChangedOpenApiAccessMode: { mountId: Schema.String, accessMode: ConnectorAccessMode },
  ChangedMountAccessMode: {
    scope: ConnectorScope,
    scopeId: Schema.String,
    mountId: Schema.String,
    accessMode: ConnectorAccessMode
  },
  SettledMutation: {
    error: Schema.NullOr(Schema.String)
  },
  ToggledAddApiForm: { open: Schema.Boolean },
  ChangedAlias: { value: Schema.String },
  ChangedSpec: { value: Schema.String },
  ChangedAccessModeDraft: { value: ConnectorAccessMode },
  ChangedAuthTypeDraft: { value: OpenApiAuthType },
  ChangedHeaderName: { value: Schema.String },
  ChangedQueryParam: { value: Schema.String },
  ChangedToken: { value: Schema.String },
  ChangedUsername: { value: Schema.String },
  ChangedPassword: { value: Schema.String },
  SubmittedAddApi: {},
  SettledAddApi: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  ToggledGitHubTokenForm: { open: Schema.Boolean },
  ChangedGitHubToken: { value: Schema.String },
  SubmittedGitHubToken: {},
  SettledSaveGitHubToken: {
    ok: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    toolsCount: Schema.Number,
    error: Schema.NullOr(Schema.String)
  },
  ClickedDisconnectGitHub: {},
  SettledDisconnectGitHub: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  }
})
export type SettingsConnectorsMessage = typeof SettingsConnectorsMessage.Type

export interface ProviderRowSpec {
  readonly provider: ScopedOAuthProviderKind
  readonly name: string
  readonly icon: IconName
  readonly recommendedScope: string
}

export const OAUTH_PROVIDER_ROWS: ReadonlyArray<ProviderRowSpec> = [
  { provider: "google_drive", name: "Google Drive", icon: "folder", recommendedScope: "Personal / Team" },
  { provider: "google_workspace", name: "Google Workspace", icon: "globe", recommendedScope: "Personal" },
  { provider: "slack", name: "Slack", icon: "message-square", recommendedScope: "Team" },
  { provider: "notion", name: "Notion", icon: "file-text", recommendedScope: "Team" },
  { provider: "jira", name: "Jira", icon: "layers", recommendedScope: "Team" },
  { provider: "figma", name: "Figma", icon: "palette", recommendedScope: "Team" },
  { provider: "linear", name: "Linear", icon: "activity", recommendedScope: "Team" },
  { provider: "dropbox", name: "Dropbox", icon: "cloud", recommendedScope: "Personal" }
]

export const ACCESS_MODE_ITEMS = [
  { value: "read_only", label: "Read" },
  { value: "approval_gated_write", label: "Ask" },
  { value: "read_write", label: "Write" }
] as const

export const AUTH_TYPE_ITEMS = [
  { value: "none", label: "None" },
  { value: "bearer", label: "Bearer" },
  { value: "api_key_header", label: "Header" },
  { value: "api_key_query", label: "Query" },
  { value: "basic", label: "Basic" }
] as const

export const isAccessMode = (v: string): v is ConnectorAccessMode =>
  v === "read_only" || v === "approval_gated_write" || v === "read_write"

export const isAuthType = (v: string): v is OpenApiAuthType =>
  v === "none" ||
  v === "bearer" ||
  v === "api_key_header" ||
  v === "api_key_query" ||
  v === "basic"

export const providerDisplayName = (provider: string): string => {
  const found = OAUTH_PROVIDER_ROWS.find((p) => p.provider === provider)
  if (found) return found.name
  if (provider === "github") return "GitHub"
  return provider
}

const readJsonObject = async (res: Response): Promise<Record<string, unknown>> => {
  try {
    const raw: unknown = await res.json()
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  } catch (err) {
    recordNonFatalError("SettingsConnectorsPanel", err, "readJsonObject")
    return {}
  }
}

export const effectiveTeams = (
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel
): ReadonlyArray<{ readonly id: string; readonly name: string }> =>
  props.teams.length > 0 ? props.teams : model.fetchedTeams

export const effectiveProjects = (
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel
): ReadonlyArray<{ readonly id: string; readonly name: string; readonly teamId?: string | null | undefined }> =>
  props.projects.length > 0 ? props.projects : model.fetchedProjects

export const resolveActiveTarget = (
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel
): { readonly scope: ConnectorScope; readonly targetId: string | null } => {
  if (model.scope === "team") {
    const teams = effectiveTeams(props, model)
    const id = model.selectedTeamId ?? props.activeTeamId ?? teams[0]?.id ?? null
    return { scope: "team", targetId: id }
  }
  if (model.scope === "project") {
    const projects = effectiveProjects(props, model)
    const id = model.selectedProjectId ?? projects[0]?.id ?? null
    return { scope: "project", targetId: id }
  }
  return { scope: "account", targetId: props.accountId ?? null }
}

export const LoadScopeConnectorsCmd = Command.make(
  "openagents/SettingsConnectorsLoad",
  {
    args: {
      key: Schema.String,
      scope: ConnectorScope,
      targetId: Schema.NullOr(Schema.String),
      fetchScopes: Schema.Boolean
    },
    mode: "switch"
  },
  ({ key, scope, targetId, fetchScopes }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        if ((scope === "team" || scope === "project") && !targetId) {
          return SettingsConnectorsMessage.SettledLoad({
            key,
            teams: [],
            projects: [],
            connections: [],
            mounts: [],
            openApiConnectors: [],
            githubConnected: null,
            githubLogin: null,
            githubToolsCount: 0,
            error: null
          })
        }
        const oauthParams = new URLSearchParams({ ownerScope: scope })
        if (targetId) oauthParams.set("ownerId", targetId)

        const openApiParams = new URLSearchParams()
        if (scope === "team" && targetId) openApiParams.set("teamId", targetId)
        if (scope === "project" && targetId) openApiParams.set("projectId", targetId)
        const openApiUrl = openApiParams.toString()
          ? `/api/connectors/openapi?${openApiParams.toString()}`
          : "/api/connectors/openapi"

        const fetchOpts = {
          credentials: "same-origin" as const,
          cache: "no-store" as const,
          timeoutMs: 12_000
        }

        const [oauthRes, mountsRes, openApiRes, teamsRes, projectsRes, githubRes] = await Promise.all([
          defaultApiHttpBoundary.fetch(`/api/oauth-connections?${oauthParams.toString()}`, fetchOpts),
          targetId
            ? defaultApiHttpBoundary.fetch(
                `/api/scopes/${encodeURIComponent(scope)}/${encodeURIComponent(targetId)}/connectors`,
                fetchOpts
              )
            : Promise.resolve(null),
          defaultApiHttpBoundary.fetch(openApiUrl, fetchOpts),
          fetchScopes ? defaultApiHttpBoundary.fetch("/api/teams", fetchOpts) : Promise.resolve(null),
          fetchScopes ? defaultApiHttpBoundary.fetch("/api/projects", fetchOpts) : Promise.resolve(null),
          scope === "account"
            ? defaultApiHttpBoundary.fetch("/api/integrations/github/token", fetchOpts).catch((err) => {
                recordNonFatalError("SettingsConnectorsPanel", err, "fetchGitHubTokenStatus")
                return null
              })
            : Promise.resolve(null)
        ])

        const fetchedTeams: Array<{ id: string; name: string }> = []
        if (teamsRes && teamsRes.ok) {
          const data = await readJsonObject(teamsRes)
          const rawTeams = Array.isArray(data["teams"]) ? data["teams"] : []
          for (const item of rawTeams) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            if (typeof rec["id"] === "string" && typeof rec["name"] === "string") {
              fetchedTeams.push({ id: rec["id"], name: rec["name"] })
            }
          }
        }

        const fetchedProjects: Array<{ id: string; name: string; teamId: string | null }> = []
        if (projectsRes && projectsRes.ok) {
          const data = await readJsonObject(projectsRes)
          const rawProjects = Array.isArray(data["projects"]) ? data["projects"] : []
          for (const item of rawProjects) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            if (typeof rec["id"] === "string" && typeof rec["name"] === "string") {
              fetchedProjects.push({
                id: rec["id"],
                name: rec["name"],
                teamId: typeof rec["teamId"] === "string" ? rec["teamId"] : null
              })
            }
          }
        }

        const connections: Array<LiveOAuthConnection> = []
        if (oauthRes.ok) {
          const data = await readJsonObject(oauthRes)
          const rawList = Array.isArray(data["connections"]) ? data["connections"] : []
          for (const item of rawList) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            if (typeof rec["connectionId"] !== "string" || typeof rec["provider"] !== "string") continue
            if (rec["provider"] === "custom_mcp") continue
            connections.push({
              connectionId: rec["connectionId"],
              provider: rec["provider"],
              displayName:
                typeof rec["displayName"] === "string" && rec["displayName"].trim().length > 0
                  ? rec["displayName"]
                  : providerDisplayName(rec["provider"]),
              ...(typeof rec["accountLabel"] === "string" ? { accountLabel: rec["accountLabel"] } : {}),
              status: typeof rec["status"] === "string" ? rec["status"] : "connected",
              ownerScope: typeof rec["ownerScope"] === "string" ? rec["ownerScope"] : scope,
              ownerId: typeof rec["ownerId"] === "string" ? rec["ownerId"] : (targetId ?? "")
            })
          }
        }

        const mounts: Array<LiveConnectorMount> = []
        if (mountsRes && mountsRes.ok) {
          const data = await readJsonObject(mountsRes)
          const rawMounts = Array.isArray(data["mounts"]) ? data["mounts"] : []
          for (const item of rawMounts) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            if (typeof rec["mountId"] !== "string" || typeof rec["provider"] !== "string") continue
            if (rec["provider"] === "custom_mcp") continue
            const mode =
              typeof rec["accessMode"] === "string" && isAccessMode(rec["accessMode"])
                ? rec["accessMode"]
                : "read_only"
            mounts.push({
              mountId: rec["mountId"],
              connectionId: typeof rec["connectionId"] === "string" ? rec["connectionId"] : "",
              provider: rec["provider"],
              displayName:
                typeof rec["displayName"] === "string" && rec["displayName"].trim().length > 0
                  ? rec["displayName"]
                  : providerDisplayName(rec["provider"]),
              targetScope: typeof rec["targetScope"] === "string" ? rec["targetScope"] : scope,
              targetId: typeof rec["targetId"] === "string" ? rec["targetId"] : (targetId ?? ""),
              visibility: typeof rec["visibility"] === "string" ? rec["visibility"] : "private",
              accessMode: mode,
              enabled: rec["enabled"] !== false
            })
          }
        }

        const openApiConnectors: Array<LiveOpenApiConnector> = []
        if (openApiRes.ok) {
          const data = await readJsonObject(openApiRes)
          const bucketKey = scope === "account" ? "personal" : scope
          const rawList = Array.isArray(data[bucketKey]) ? data[bucketKey] : []
          for (const item of rawList) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            if (typeof rec["mountId"] !== "string" || typeof rec["alias"] !== "string") continue
            const mode =
              typeof rec["accessMode"] === "string" && isAccessMode(rec["accessMode"])
                ? rec["accessMode"]
                : "approval_gated_write"
            const authType =
              typeof rec["authType"] === "string" && isAuthType(rec["authType"])
                ? rec["authType"]
                : "none"
            openApiConnectors.push({
              mountId: rec["mountId"],
              connectionId: typeof rec["connectionId"] === "string" ? rec["connectionId"] : "",
              alias: rec["alias"],
              displayName:
                typeof rec["displayName"] === "string" && rec["displayName"].trim().length > 0
                  ? rec["displayName"]
                  : rec["alias"],
              targetScope: scope,
              targetId: typeof rec["targetId"] === "string" ? rec["targetId"] : (targetId ?? ""),
              visibility: typeof rec["visibility"] === "string" ? rec["visibility"] : "private",
              accessMode: mode,
              enabled: rec["enabled"] !== false,
              baseUrl: typeof rec["baseUrl"] === "string" ? rec["baseUrl"] : "",
              authType,
              hasCredential: rec["hasCredential"] === true,
              toolCount: typeof rec["toolCount"] === "number" ? rec["toolCount"] : 0
            })
          }
        }

        let githubConnected: boolean | null = null
        let githubLogin: string | null = null
        let githubToolsCount = 0
        if (githubRes && githubRes.ok) {
          const ghData = await readJsonObject(githubRes)
          if (typeof ghData["connected"] === "boolean") {
            githubConnected = ghData["connected"]
            githubLogin =
              typeof ghData["login"] === "string" && ghData["login"].trim().length > 0
                ? ghData["login"].trim()
                : null
            githubToolsCount = Array.isArray(ghData["toolNames"]) ? ghData["toolNames"].length : 0
          }
        }

        return SettingsConnectorsMessage.SettledLoad({
          key,
          teams: fetchedTeams,
          projects: fetchedProjects,
          connections,
          mounts,
          openApiConnectors,
          githubConnected,
          githubLogin,
          githubToolsCount,
          error: null
        })
      } catch (err) {
        return SettingsConnectorsMessage.SettledLoad({
          key,
          teams: [],
          projects: [],
          connections: [],
          mounts: [],
          openApiConnectors: [],
          githubConnected: null,
          githubLogin: null,
          githubToolsCount: 0,
          error: err instanceof Error ? err.message : "Load failed."
        })
      }
    })
)

export const StartOAuthCmd = Command.make(
  "openagents/SettingsConnectorsStartOAuth",
  {
    args: {
      provider: Schema.String,
      ownerScope: ConnectorScope,
      ownerId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ provider, ownerScope, ownerId }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/oauth-connections/${encodeURIComponent(provider)}/start`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ownerScope,
              ...(ownerId ? { ownerId } : {}),
              accessMode: "approval_gated_write",
              returnTo: "/settings/connectors"
            }),
            timeoutMs: 12_000
          }
        )
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConnectorsMessage.SettledStartOAuth({
            provider,
            authorizeUrl: null,
            error: typeof data["error"] === "string" ? data["error"] : `Connect failed (${res.status}).`
          })
        }
        const authorizeUrl =
          typeof data["authorizeUrl"] === "string" && data["authorizeUrl"].length > 0
            ? data["authorizeUrl"]
            : null
        if (authorizeUrl && typeof window !== "undefined" && typeof window.location?.assign === "function") {
          try {
            window.location.assign(authorizeUrl)
          } catch (navErr) {
            recordNonFatalError("SettingsConnectorsPanel", navErr, "locationAssign")
          }
        }
        return SettingsConnectorsMessage.SettledStartOAuth({
          provider,
          authorizeUrl,
          error: authorizeUrl ? null : "OAuth error."
        })
      } catch (err) {
        return SettingsConnectorsMessage.SettledStartOAuth({
          provider,
          authorizeUrl: null,
          error: err instanceof Error ? err.message : "OAuth failed."
        })
      }
    })
)

export const DisconnectOAuthCmd = Command.make(
  "openagents/SettingsConnectorsDisconnectOAuth",
  {
    args: { connectionId: Schema.String },
    mode: "queue"
  },
  ({ connectionId }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/oauth-connections/${encodeURIComponent(connectionId)}`,
          { method: "DELETE", credentials: "same-origin", timeoutMs: 12_000 }
        )
        if (!res.ok) {
          const data = await readJsonObject(res)
          return SettingsConnectorsMessage.SettledMutation({
            error: typeof data["error"] === "string" ? data["error"] : `Disconnect failed (${res.status}).`
          })
        }
        return SettingsConnectorsMessage.SettledMutation({ error: null })
      } catch (err) {
        return SettingsConnectorsMessage.SettledMutation({
          error: err instanceof Error ? err.message : "Disconnect failed."
        })
      }
    })
)

export const RemoveOpenApiCmd = Command.make(
  "openagents/SettingsConnectorsRemoveOpenApi",
  {
    args: { mountId: Schema.String },
    mode: "queue"
  },
  ({ mountId }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/connectors/openapi/${encodeURIComponent(mountId)}`,
          { method: "DELETE", credentials: "same-origin", timeoutMs: 12_000 }
        )
        if (!res.ok) {
          const data = await readJsonObject(res)
          return SettingsConnectorsMessage.SettledMutation({
            error: typeof data["error"] === "string" ? data["error"] : `Remove failed (${res.status}).`
          })
        }
        return SettingsConnectorsMessage.SettledMutation({ error: null })
      } catch (err) {
        return SettingsConnectorsMessage.SettledMutation({
          error: err instanceof Error ? err.message : "Remove failed."
        })
      }
    })
)

export const PatchOpenApiAccessModeCmd = Command.make(
  "openagents/SettingsConnectorsPatchOpenApiAccessMode",
  {
    args: { mountId: Schema.String, accessMode: ConnectorAccessMode },
    mode: "queue"
  },
  ({ mountId, accessMode }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/connectors/openapi/${encodeURIComponent(mountId)}`,
          {
            method: "PATCH",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accessMode }),
            timeoutMs: 12_000
          }
        )
        if (!res.ok) {
          const data = await readJsonObject(res)
          return SettingsConnectorsMessage.SettledMutation({
            error: typeof data["error"] === "string" ? data["error"] : `Update failed (${res.status}).`
          })
        }
        return SettingsConnectorsMessage.SettledMutation({ error: null })
      } catch (err) {
        return SettingsConnectorsMessage.SettledMutation({
          error: err instanceof Error ? err.message : "Update failed."
        })
      }
    })
)

export const PatchMountAccessModeCmd = Command.make(
  "openagents/SettingsConnectorsPatchMountAccessMode",
  {
    args: {
      scope: ConnectorScope,
      scopeId: Schema.String,
      mountId: Schema.String,
      accessMode: ConnectorAccessMode
    },
    mode: "queue"
  },
  ({ scope, scopeId, mountId, accessMode }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/scopes/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}/connectors/${encodeURIComponent(mountId)}`,
          {
            method: "PATCH",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ accessMode }),
            timeoutMs: 12_000
          }
        )
        if (!res.ok) {
          const data = await readJsonObject(res)
          return SettingsConnectorsMessage.SettledMutation({
            error: typeof data["error"] === "string" ? data["error"] : `Update failed (${res.status}).`
          })
        }
        return SettingsConnectorsMessage.SettledMutation({ error: null })
      } catch (err) {
        return SettingsConnectorsMessage.SettledMutation({
          error: err instanceof Error ? err.message : "Update failed."
        })
      }
    })
)

export const CreateOpenApiCmd = Command.make(
  "openagents/SettingsConnectorsCreateOpenApi",
  {
    args: {
      scope: ConnectorScope,
      scopeId: Schema.NullOr(Schema.String),
      alias: Schema.String,
      specInput: Schema.String,
      accessMode: ConnectorAccessMode,
      authType: OpenApiAuthType,
      headerName: Schema.String,
      queryParam: Schema.String,
      token: Schema.String,
      username: Schema.String,
      password: Schema.String
    },
    mode: "queue"
  },
  (args) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      const alias = args.alias.trim()
      const rawSpec = args.specInput.trim()
      if (!alias) {
        return SettingsConnectorsMessage.SettledAddApi({ ok: false, error: "Alias required." })
      }
      if (!rawSpec) {
        return SettingsConnectorsMessage.SettledAddApi({ ok: false, error: "Spec required." })
      }
      if (args.scope !== "account" && !args.scopeId) {
        return SettingsConnectorsMessage.SettledAddApi({ ok: false, error: "Pick scope." })
      }

      let specJson: unknown = undefined
      let specUrl: string | undefined = undefined
      if (rawSpec.startsWith("{")) {
        try {
          specJson = JSON.parse(rawSpec)
        } catch (jsonErr) {
          recordNonFatalError("SettingsConnectorsPanel", jsonErr, "parseOpenApiSpec")
          return SettingsConnectorsMessage.SettledAddApi({ ok: false, error: "Invalid JSON." })
        }
      } else {
        specUrl = rawSpec
      }

      try {
        const res = await defaultApiHttpBoundary.fetch("/api/connectors/openapi", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            scope: args.scope,
            ...(args.scope !== "account" && args.scopeId ? { scopeId: args.scopeId } : {}),
            visibility: args.scope === "account" ? "private" : "team",
            alias,
            accessMode: args.accessMode,
            ...(specJson !== undefined ? { specJson } : {}),
            ...(specUrl !== undefined ? { specUrl } : {}),
            authType: args.authType,
            ...(args.headerName.trim() ? { headerName: args.headerName.trim() } : {}),
            ...(args.queryParam.trim() ? { queryParam: args.queryParam.trim() } : {}),
            ...(args.token.trim() ? { token: args.token.trim() } : {}),
            ...(args.username.trim() ? { username: args.username.trim() } : {}),
            ...(args.password ? { password: args.password } : {})
          }),
          timeoutMs: 20_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConnectorsMessage.SettledAddApi({
            ok: false,
            error: typeof data["error"] === "string" ? data["error"] : `Save failed (${res.status}).`
          })
        }
        return SettingsConnectorsMessage.SettledAddApi({ ok: true, error: null })
      } catch (err) {
        return SettingsConnectorsMessage.SettledAddApi({
          ok: false,
          error: err instanceof Error ? err.message : "Save failed."
        })
      }
    })
)

export const SaveGitHubTokenCmd = Command.make(
  "openagents/SettingsConnectorsSaveGitHubToken",
  {
    args: { token: Schema.String },
    mode: "queue"
  },
  ({ token }) =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      const cleanToken = token.trim()
      if (!cleanToken) {
        return SettingsConnectorsMessage.SettledSaveGitHubToken({
          ok: false,
          login: null,
          toolsCount: 0,
          error: "Token required."
        })
      }
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/integrations/github/token", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: cleanToken }),
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConnectorsMessage.SettledSaveGitHubToken({
            ok: false,
            login: null,
            toolsCount: 0,
            error: typeof data["error"] === "string" ? data["error"] : `Save failed (${res.status}).`
          })
        }
        const login =
          typeof data["login"] === "string" && data["login"].trim().length > 0
            ? data["login"].trim()
            : null
        const toolsCount = Array.isArray(data["toolNames"]) ? data["toolNames"].length : 0
        return SettingsConnectorsMessage.SettledSaveGitHubToken({
          ok: true,
          login,
          toolsCount,
          error: null
        })
      } catch (err) {
        return SettingsConnectorsMessage.SettledSaveGitHubToken({
          ok: false,
          login: null,
          toolsCount: 0,
          error: err instanceof Error ? err.message : "Save failed."
        })
      }
    })
)

export const DisconnectGitHubTokenCmd = Command.make(
  "openagents/SettingsConnectorsDisconnectGitHubToken",
  {
    args: {},
    mode: "queue"
  },
  () =>
    Effect.promise<SettingsConnectorsMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/integrations/github/token", {
          method: "DELETE",
          credentials: "same-origin",
          timeoutMs: 12_000
        })
        if (!res.ok) {
          const data = await readJsonObject(res)
          return SettingsConnectorsMessage.SettledDisconnectGitHub({
            ok: false,
            error:
              typeof data["error"] === "string"
                ? data["error"]
                : `Disconnect failed (${res.status}).`
          })
        }
        return SettingsConnectorsMessage.SettledDisconnectGitHub({ ok: true, error: null })
      } catch (err) {
        return SettingsConnectorsMessage.SettledDisconnectGitHub({
          ok: false,
          error: err instanceof Error ? err.message : "Disconnect failed."
        })
      }
    })
)
