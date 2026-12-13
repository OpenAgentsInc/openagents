import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import {
  ConnectorAccessMode,
  ConnectorScope,
  type ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import {
  Alert,
  Button,
  ButtonLink,
  type IconName,
  Input,
  SegmentedControl,
  Select,
  SettingsRow,
  SettingsSection,
  Textarea
} from "@openagentsinc/ui"

const OpenApiAuthType = Schema.Literals([
  "none",
  "bearer",
  "api_key_header",
  "api_key_query",
  "basic"
])
type OpenApiAuthType = typeof OpenApiAuthType.Type

const TeamSummaryOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String
})

const ProjectSummaryOption = Schema.Struct({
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

const LiveOAuthConnection = Schema.Struct({
  connectionId: Schema.String,
  provider: Schema.String,
  displayName: Schema.String,
  accountLabel: Schema.optional(Schema.String),
  status: Schema.String,
  ownerScope: Schema.String,
  ownerId: Schema.String
})
type LiveOAuthConnection = typeof LiveOAuthConnection.Type

const LiveConnectorMount = Schema.Struct({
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
type LiveConnectorMount = typeof LiveConnectorMount.Type

const LiveOpenApiConnector = Schema.Struct({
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
type LiveOpenApiConnector = typeof LiveOpenApiConnector.Type

const SettingsConnectorsModel = Schema.Struct({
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
  passwordDraft: Schema.String
})
type SettingsConnectorsModel = typeof SettingsConnectorsModel.Type

const SettingsConnectorsMessage = UiSchema.TaggedEnum({
  RequestedLoad: { key: Schema.String },
  SettledLoad: {
    key: Schema.String,
    teams: Schema.Array(TeamSummaryOption),
    projects: Schema.Array(ProjectSummaryOption),
    connections: Schema.Array(LiveOAuthConnection),
    mounts: Schema.Array(LiveConnectorMount),
    openApiConnectors: Schema.Array(LiveOpenApiConnector),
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
  }
})
type SettingsConnectorsMessage = typeof SettingsConnectorsMessage.Type

interface ProviderRowSpec {
  readonly provider: ScopedOAuthProviderKind
  readonly name: string
  readonly icon: IconName
  readonly recommendedScope: string
}

const OAUTH_PROVIDER_ROWS: ReadonlyArray<ProviderRowSpec> = [
  { provider: "google_drive", name: "Google Drive", icon: "folder", recommendedScope: "Personal / Team" },
  { provider: "google_workspace", name: "Google Workspace", icon: "globe", recommendedScope: "Personal" },
  { provider: "slack", name: "Slack", icon: "message-square", recommendedScope: "Team" },
  { provider: "notion", name: "Notion", icon: "file-text", recommendedScope: "Team" },
  { provider: "jira", name: "Jira", icon: "layers", recommendedScope: "Team" },
  { provider: "figma", name: "Figma", icon: "palette", recommendedScope: "Team" },
  { provider: "linear", name: "Linear", icon: "activity", recommendedScope: "Team" },
  { provider: "dropbox", name: "Dropbox", icon: "cloud", recommendedScope: "Personal" }
]

const ACCESS_MODE_ITEMS = [
  { value: "read_only", label: "Read" },
  { value: "approval_gated_write", label: "Ask" },
  { value: "read_write", label: "Write" }
] as const

const AUTH_TYPE_ITEMS = [
  { value: "none", label: "None" },
  { value: "bearer", label: "Bearer" },
  { value: "api_key_header", label: "Header" },
  { value: "api_key_query", label: "Query" },
  { value: "basic", label: "Basic" }
] as const

const isAccessMode = (v: string): v is ConnectorAccessMode =>
  v === "read_only" || v === "approval_gated_write" || v === "read_write"

const isAuthType = (v: string): v is OpenApiAuthType =>
  v === "none" ||
  v === "bearer" ||
  v === "api_key_header" ||
  v === "api_key_query" ||
  v === "basic"

const providerDisplayName = (provider: string): string => {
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
  } catch {
    return {}
  }
}

const effectiveTeams = (
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel
): ReadonlyArray<{ readonly id: string; readonly name: string }> =>
  props.teams.length > 0 ? props.teams : model.fetchedTeams

const effectiveProjects = (
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel
): ReadonlyArray<{ readonly id: string; readonly name: string; readonly teamId?: string | null | undefined }> =>
  props.projects.length > 0 ? props.projects : model.fetchedProjects

const resolveActiveTarget = (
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

const LoadScopeConnectorsCmd = Command.make(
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

        const [oauthRes, mountsRes, openApiRes, teamsRes, projectsRes] = await Promise.all([
          defaultApiHttpBoundary.fetch(`/api/oauth-connections?${oauthParams.toString()}`, fetchOpts),
          targetId
            ? defaultApiHttpBoundary.fetch(
                `/api/scopes/${encodeURIComponent(scope)}/${encodeURIComponent(targetId)}/connectors`,
                fetchOpts
              )
            : Promise.resolve(null),
          defaultApiHttpBoundary.fetch(openApiUrl, fetchOpts),
          fetchScopes ? defaultApiHttpBoundary.fetch("/api/teams", fetchOpts) : Promise.resolve(null),
          fetchScopes ? defaultApiHttpBoundary.fetch("/api/projects", fetchOpts) : Promise.resolve(null)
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
            const mode = typeof rec["accessMode"] === "string" && isAccessMode(rec["accessMode"])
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
            const mode = typeof rec["accessMode"] === "string" && isAccessMode(rec["accessMode"])
              ? rec["accessMode"]
              : "approval_gated_write"
            const authType = typeof rec["authType"] === "string" && isAuthType(rec["authType"])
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

        return SettingsConnectorsMessage.SettledLoad({
          key,
          teams: fetchedTeams,
          projects: fetchedProjects,
          connections,
          mounts,
          openApiConnectors,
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
          error: err instanceof Error ? err.message : "Load failed."
        })
      }
    })
)

const StartOAuthCmd = Command.make(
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
          } catch {
            // Non-navigation test host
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

const DisconnectOAuthCmd = Command.make(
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

const RemoveOpenApiCmd = Command.make(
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

const PatchOpenApiAccessModeCmd = Command.make(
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

const PatchMountAccessModeCmd = Command.make(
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

const CreateOpenApiCmd = Command.make(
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
        } catch {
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

export const SettingsConnectorsPanel = Html.component({
  name: "SettingsConnectorsPanel",
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel,
  message: SettingsConnectorsMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    scope: "account" as ConnectorScope,
    selectedTeamId: props.activeTeamId ?? props.teams[0]?.id ?? null,
    selectedProjectId: props.projects[0]?.id ?? null,
    loadedKey: null,
    refreshTick: 0,
    loading: false,
    fetchedTeams: [],
    fetchedProjects: [],
    connections: [],
    mounts: [],
    openApiConnectors: [],
    busyProvider: null,
    busyMountId: null,
    authorizeUrl: null,
    authorizeProvider: null,
    error: null,
    formOpen: false,
    submittingForm: false,
    aliasDraft: "",
    specDraft: "",
    accessModeDraft: "approval_gated_write" as ConnectorAccessMode,
    authTypeDraft: "none" as OpenApiAuthType,
    headerNameDraft: "X-API-Key",
    queryParamDraft: "api_key",
    tokenDraft: "",
    usernameDraft: "",
    passwordDraft: ""
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") return []
    const { scope, targetId } = resolveActiveTarget(props, model)
    const desiredKey = `${scope}:${targetId ?? "self"}:${model.refreshTick}`
    if (model.loadedKey === desiredKey) return []
    return [
      Subscription.make(
        `settings/connectors-load/${desiredKey}`,
        Stream.make(SettingsConnectorsMessage.RequestedLoad({ key: desiredKey }))
      )
    ]
  },
  update: {
    RequestedLoad: ($, { key }) => {
      const { scope, targetId } = resolveActiveTarget($.props, $.model)
      const fetchScopes =
        ($.props.teams.length === 0 && $.model.fetchedTeams.length === 0) ||
        ($.props.projects.length === 0 && $.model.fetchedProjects.length === 0)
      return $.evolve({ loading: true, loadedKey: key }).run(
        LoadScopeConnectorsCmd.make({ key, scope, targetId, fetchScopes })
      )
    },
    SettledLoad: ($, { key, teams, projects, connections, mounts, openApiConnectors, error }) =>
      $.model.loadedKey !== key
        ? $
        : $.evolve({
            loading: false,
            ...(teams.length > 0 ? { fetchedTeams: [...teams] } : {}),
            ...(projects.length > 0 ? { fetchedProjects: [...projects] } : {}),
            connections: [...connections],
            mounts: [...mounts],
            openApiConnectors: [...openApiConnectors],
            error
          }),
    SelectedScope: ($, { scope }) =>
      $.evolve({
        scope,
        error: null,
        authorizeUrl: null,
        authorizeProvider: null
      }),
    SelectedTeam: ($, { teamId }) =>
      $.evolve({ selectedTeamId: teamId, error: null }),
    SelectedProject: ($, { projectId }) =>
      $.evolve({ selectedProjectId: projectId, error: null }),
    ClickedStartOAuth: ($, { provider }) => {
      const { scope, targetId } = resolveActiveTarget($.props, $.model)
      return $.evolve({
        busyProvider: provider,
        error: null,
        authorizeUrl: null,
        authorizeProvider: null
      }).run(StartOAuthCmd.make({ provider, ownerScope: scope, ownerId: targetId }))
    },
    SettledStartOAuth: ($, { provider, authorizeUrl, error }) =>
      $.evolve({
        busyProvider: null,
        authorizeUrl,
        authorizeProvider: authorizeUrl ? provider : null,
        error
      }),
    ClickedDisconnectOAuth: ($, { connectionId }) =>
      $.evolve({ busyMountId: connectionId, error: null }).run(
        DisconnectOAuthCmd.make({ connectionId })
      ),
    ClickedRemoveOpenApi: ($, { mountId }) =>
      $.evolve({ busyMountId: mountId, error: null }).run(
        RemoveOpenApiCmd.make({ mountId })
      ),
    ChangedOpenApiAccessMode: ($, { mountId, accessMode }) =>
      $.evolve({
        busyMountId: mountId,
        error: null,
        openApiConnectors: $.model.openApiConnectors.map((c) =>
          c.mountId === mountId ? { ...c, accessMode } : c
        )
      }).run(PatchOpenApiAccessModeCmd.make({ mountId, accessMode })),
    ChangedMountAccessMode: ($, { scope, scopeId, mountId, accessMode }) =>
      $.evolve({
        busyMountId: mountId,
        error: null,
        mounts: $.model.mounts.map((m) =>
          m.mountId === mountId ? { ...m, accessMode } : m
        )
      }).run(PatchMountAccessModeCmd.make({ scope, scopeId, mountId, accessMode })),
    SettledMutation: ($, { error }) =>
      $.evolve({
        busyMountId: null,
        error,
        refreshTick: $.model.refreshTick + 1
      }),
    ToggledAddApiForm: ($, { open }) =>
      $.evolve({ formOpen: open, error: null }),
    ChangedAlias: ($, { value }) => $.evolve({ aliasDraft: value }),
    ChangedSpec: ($, { value }) => $.evolve({ specDraft: value }),
    ChangedAccessModeDraft: ($, { value }) => $.evolve({ accessModeDraft: value }),
    ChangedAuthTypeDraft: ($, { value }) => $.evolve({ authTypeDraft: value }),
    ChangedHeaderName: ($, { value }) => $.evolve({ headerNameDraft: value }),
    ChangedQueryParam: ($, { value }) => $.evolve({ queryParamDraft: value }),
    ChangedToken: ($, { value }) => $.evolve({ tokenDraft: value }),
    ChangedUsername: ($, { value }) => $.evolve({ usernameDraft: value }),
    ChangedPassword: ($, { value }) => $.evolve({ passwordDraft: value }),
    SubmittedAddApi: ($) => {
      const { scope, targetId } = resolveActiveTarget($.props, $.model)
      return $.evolve({ submittingForm: true, error: null }).run(
        CreateOpenApiCmd.make({
          scope,
          scopeId: targetId,
          alias: $.model.aliasDraft,
          specInput: $.model.specDraft,
          accessMode: $.model.accessModeDraft,
          authType: $.model.authTypeDraft,
          headerName: $.model.headerNameDraft,
          queryParam: $.model.queryParamDraft,
          token: $.model.tokenDraft,
          username: $.model.usernameDraft,
          password: $.model.passwordDraft
        })
      )
    },
    SettledAddApi: ($, { ok, error }) =>
      ok
        ? $.evolve({
            submittingForm: false,
            formOpen: false,
            aliasDraft: "",
            specDraft: "",
            tokenDraft: "",
            usernameDraft: "",
            passwordDraft: "",
            error: null,
            refreshTick: $.model.refreshTick + 1
          })
        : $.evolve({
            submittingForm: false,
            error
          })
  },
  view: (h, model) => {
    const props = h.props
    const { scope, targetId } = resolveActiveTarget(props, model)
    const teams = effectiveTeams(props, model)
    const projects = effectiveProjects(props, model)
    const teamOptions = teams.map((t) => ({ value: t.id, label: t.name }))
    const projectOptions = projects.map((p) => ({ value: p.id, label: p.name }))

    const scopeOptions = [
      { value: "account", label: "Personal" },
      ...(teams.length > 0 ? [{ value: "team", label: "Team" }] : []),
      ...(projects.length > 0 ? [{ value: "project", label: "Project" }] : [])
    ]

    const connectedRows = [
      scope === "account"
        ? SettingsRow(h, {
            key: "connector-github",
            icon: "git-branch",
            pair: {
              primary: "GitHub",
              muted: props.githubConnected
                ? props.githubLogin
                  ? `@${props.githubLogin}`
                  : "Connected"
                : "Disconnected"
            },
            control: ButtonLink(h, {
              href: "/api/auth/github/connect?return_to=%2Fsettings%2Fconnectors",
              variant: props.githubConnected ? "ghost" : "outline",
              color: "secondary",
              size: "xs",
              children: props.githubConnected ? "Reconnect" : "Connect"
            })
          })
        : null,

      ...model.connections.map((conn) => {
        const matchingMount = model.mounts.find((m) => m.connectionId === conn.connectionId) ?? null
        const isOk = conn.status === "connected"
        return SettingsRow(h, {
          key: `oauth-${conn.connectionId}`,
          ring: { state: "semantic", tone: isOk ? "ok" : "alert", size: 12 },
          pair: {
            primary: conn.displayName,
            muted: conn.accountLabel || (isOk ? "Connected" : conn.status)
          },
          control: h.div.class("flex items-center gap-2").children(
            matchingMount && targetId
              ? Select(h, {
                  key: `mount-mode-${matchingMount.mountId}`,
                  props: {
                    value: matchingMount.accessMode,
                    items: [...ACCESS_MODE_ITEMS],
                    size: "xs",
                    variant: "outline",
                    ariaLabel: `${conn.displayName} access`,
                    testId: `connector-mount-access-${matchingMount.mountId}`,
                    disabled: model.busyMountId === matchingMount.mountId
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      isAccessMode(value)
                        ? SettingsConnectorsMessage.ChangedMountAccessMode({
                            scope,
                            scopeId: targetId,
                            mountId: matchingMount.mountId,
                            accessMode: value
                          })
                        : undefined
                  }
                })
              : null,
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              disabled: model.busyMountId === conn.connectionId,
              attrs: { "data-testid": `connector-disconnect-${conn.connectionId}` },
              onClick: SettingsConnectorsMessage.ClickedDisconnectOAuth({
                connectionId: conn.connectionId
              }),
              children: "Disconnect"
            })
          )
        })
      }),

      ...model.openApiConnectors.map((api) =>
        SettingsRow(h, {
          key: `openapi-${api.mountId}`,
          ring: api.enabled
            ? { state: "semantic", tone: "ok", size: 12 }
            : { state: "idle", size: 12 },
          pair: {
            primary: api.displayName,
            muted: `${api.toolCount} tools`
          },
          control: h.div.class("flex items-center gap-2").children(
            Select(h, {
              key: `openapi-mode-${api.mountId}`,
              props: {
                value: api.accessMode,
                items: [...ACCESS_MODE_ITEMS],
                size: "xs",
                variant: "outline",
                ariaLabel: `${api.displayName} access`,
                testId: `openapi-access-${api.mountId}`,
                disabled: model.busyMountId === api.mountId
              },
              onEmit: {
                Picked: ({ value }) =>
                  isAccessMode(value)
                    ? SettingsConnectorsMessage.ChangedOpenApiAccessMode({
                        mountId: api.mountId,
                        accessMode: value
                      })
                    : undefined
              }
            }),
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              disabled: model.busyMountId === api.mountId,
              attrs: { "data-testid": `openapi-remove-${api.mountId}` },
              onClick: SettingsConnectorsMessage.ClickedRemoveOpenApi({ mountId: api.mountId }),
              children: "Remove"
            })
          )
        })
      ),

      scope !== "account" &&
      model.connections.length === 0 &&
      model.openApiConnectors.length === 0 &&
      !model.loading
        ? SettingsRow(h, {
            key: "scope-empty",
            ring: { state: "idle", size: 12 },
            pair: {
              primary: "None",
              muted: scope === "team" ? "Team" : "Project"
            }
          })
        : null
    ]

    const connectedProviders = new Set(
      model.connections.filter((c) => c.status === "connected").map((c) => c.provider)
    )

    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "settings-connectors-page" })
      .children(
        model.error !== null
          ? Alert(h, {
              color: "danger",
              description: model.error,
              attrs: { "data-testid": "settings-connectors-error" }
            })
          : null,

        model.authorizeUrl !== null
          ? Alert(h, {
              color: "info",
              description: "Finish OAuth.",
              actions: [
                ButtonLink(h, {
                  href: model.authorizeUrl,
                  variant: "outline",
                  color: "secondary",
                  size: "xs",
                  attrs: {
                    target: "_blank",
                    rel: "noopener noreferrer",
                    "data-testid": "settings-connectors-oauth-link"
                  },
                  children: "Open OAuth"
                })
              ]
            })
          : null,

        SettingsSection(h, {
          key: "connectors-scope",
          title: "Scope",
          rows: [
            SettingsRow(h, {
              key: "scope-mode",
              pair: {
                primary: "Target",
                muted:
                  scope === "account"
                    ? "Private"
                    : scope === "team"
                    ? "Shared"
                    : "Scoped"
              },
              control: SegmentedControl(h, {
                value: scope,
                size: "sm",
                ariaLabel: "Connector scope",
                testId: "settings-connectors-scope",
                options: scopeOptions,
                onChange: (next) =>
                  next === "account" || next === "team" || next === "project"
                    ? SettingsConnectorsMessage.SelectedScope({ scope: next })
                    : undefined
              })
            }),
            scope === "team" && teamOptions.length > 0
              ? SettingsRow(h, {
                  key: "scope-team-picker",
                  pair: { primary: "Team", muted: "Shared" },
                  control: Select(h, {
                    key: "scope-team-select",
                    props: {
                      value: targetId,
                      items: teamOptions,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Team",
                      testId: "settings-connectors-team-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => SettingsConnectorsMessage.SelectedTeam({ teamId: value })
                    }
                  })
                })
              : null,
            scope === "project" && projectOptions.length > 0
              ? SettingsRow(h, {
                  key: "scope-project-picker",
                  pair: { primary: "Project", muted: "Scoped" },
                  control: Select(h, {
                    key: "scope-project-select",
                    props: {
                      value: targetId,
                      items: projectOptions,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Project",
                      testId: "settings-connectors-project-select"
                    },
                    onEmit: {
                      Picked: ({ value }) =>
                        SettingsConnectorsMessage.SelectedProject({ projectId: value })
                    }
                  })
                })
              : null
          ]
        }),

        SettingsSection(h, {
          key: "connectors-connected",
          title: "Connected",
          rows: connectedRows
        }),

        SettingsSection(h, {
          key: "connectors-openapi",
          title: "Custom APIs",
          rows: [
            SettingsRow(h, {
              key: "openapi-add-row",
              icon: "plug",
              pair: {
                primary: "OpenAPI spec",
                muted: "REST tools"
              },
              control: Button(h, {
                variant: model.formOpen ? "ghost" : "outline",
                color: "secondary",
                size: "xs",
                attrs: { "data-testid": "settings-openapi-add-toggle" },
                onClick: SettingsConnectorsMessage.ToggledAddApiForm({ open: !model.formOpen }),
                children: model.formOpen ? "Close" : "Add API"
              })
            })
          ],
          after: model.formOpen
            ? [
                h.div
                  .class("oa-settings-fields flex flex-col gap-3 pt-2")
                  .attrs({ "data-testid": "settings-openapi-form" })
                  .children(
                    h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Alias"),
                        Input(h, {
                          name: "alias",
                          size: "sm",
                          value: model.aliasDraft,
                          placeholder: "acme-notes",
                          disabled: model.submittingForm,
                          testId: "settings-openapi-alias",
                          onInput: (value) => SettingsConnectorsMessage.ChangedAlias({ value })
                        })
                      ),
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Access"),
                        Select(h, {
                          key: "openapi-draft-access",
                          props: {
                            value: model.accessModeDraft,
                            items: [...ACCESS_MODE_ITEMS],
                            size: "sm",
                            variant: "outline",
                            block: true,
                            ariaLabel: "OpenAPI access mode",
                            testId: "settings-openapi-access",
                            disabled: model.submittingForm
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              isAccessMode(value)
                                ? SettingsConnectorsMessage.ChangedAccessModeDraft({ value })
                                : undefined
                          }
                        })
                      )
                    ),

                    h.label.class("flex flex-col gap-1").children(
                      h.span.class("text-xs text-secondary").children("Spec"),
                      Textarea(h, {
                        name: "spec",
                        size: "sm",
                        rows: 3,
                        value: model.specDraft,
                        placeholder: "URL or JSON",
                        disabled: model.submittingForm,
                        attrs: { "data-testid": "settings-openapi-spec" },
                        onInput: (value) => SettingsConnectorsMessage.ChangedSpec({ value })
                      })
                    ),

                    h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Auth"),
                        Select(h, {
                          key: "openapi-draft-auth",
                          props: {
                            value: model.authTypeDraft,
                            items: [...AUTH_TYPE_ITEMS],
                            size: "sm",
                            variant: "outline",
                            block: true,
                            ariaLabel: "OpenAPI auth",
                            testId: "settings-openapi-auth",
                            disabled: model.submittingForm
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              isAuthType(value)
                                ? SettingsConnectorsMessage.ChangedAuthTypeDraft({ value })
                                : undefined
                          }
                        })
                      ),

                      model.authTypeDraft === "api_key_header"
                        ? h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Header"),
                            Input(h, {
                              name: "headerName",
                              size: "sm",
                              value: model.headerNameDraft,
                              placeholder: "X-API-Key",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-header-name",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedHeaderName({ value })
                            })
                          )
                        : model.authTypeDraft === "api_key_query"
                        ? h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Query param"),
                            Input(h, {
                              name: "queryParam",
                              size: "sm",
                              value: model.queryParamDraft,
                              placeholder: "api_key",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-query-param",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedQueryParam({ value })
                            })
                          )
                        : null
                    ),

                    model.authTypeDraft === "bearer" ||
                    model.authTypeDraft === "api_key_header" ||
                    model.authTypeDraft === "api_key_query"
                      ? h.label.class("flex flex-col gap-1").children(
                          h.span.class("text-xs text-secondary").children("Token"),
                          Input(h, {
                            name: "token",
                            type: "password",
                            size: "sm",
                            value: model.tokenDraft,
                            placeholder: "Secret",
                            disabled: model.submittingForm,
                            testId: "settings-openapi-token",
                            onInput: (value) => SettingsConnectorsMessage.ChangedToken({ value })
                          })
                        )
                      : null,

                    model.authTypeDraft === "basic"
                      ? h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                          h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Username"),
                            Input(h, {
                              name: "username",
                              size: "sm",
                              value: model.usernameDraft,
                              placeholder: "Username",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-username",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedUsername({ value })
                            })
                          ),
                          h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Password"),
                            Input(h, {
                              name: "password",
                              type: "password",
                              size: "sm",
                              value: model.passwordDraft,
                              placeholder: "Password",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-password",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedPassword({ value })
                            })
                          )
                        )
                      : null,

                    h.div.class("flex items-center gap-2 pt-1").children(
                      Button(h, {
                        variant: "solid",
                        color: "primary",
                        size: "sm",
                        loading: model.submittingForm,
                        disabled: model.submittingForm,
                        attrs: { "data-testid": "settings-openapi-submit" },
                        onClick: SettingsConnectorsMessage.SubmittedAddApi(),
                        children: model.submittingForm ? "Saving…" : "Save"
                      }),
                      Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "sm",
                        disabled: model.submittingForm,
                        attrs: { "data-testid": "settings-openapi-cancel" },
                        onClick: SettingsConnectorsMessage.ToggledAddApiForm({ open: false }),
                        children: "Cancel"
                      })
                    )
                  )
              ]
            : undefined
        }),

        SettingsSection(h, {
          key: "connectors-available",
          title: "Available",
          rows: OAUTH_PROVIDER_ROWS.map((entry) => {
            const isConnected = connectedProviders.has(entry.provider)
            const isBusy = model.busyProvider === entry.provider
            return SettingsRow(h, {
              key: `available-${entry.provider}`,
              icon: entry.icon,
              pair: {
                primary: entry.name,
                muted: isConnected ? "Connected" : entry.recommendedScope
              },
              control: Button(h, {
                variant: isConnected ? "ghost" : "outline",
                color: "secondary",
                size: "xs",
                loading: isBusy,
                disabled: isBusy,
                attrs: { "data-testid": `settings-connector-connect-${entry.provider}` },
                onClick: SettingsConnectorsMessage.ClickedStartOAuth({ provider: entry.provider }),
                children: isBusy ? "Connecting…" : isConnected ? "Reconnect" : "Connect"
              })
            })
          })
        })
      )
  }
})
