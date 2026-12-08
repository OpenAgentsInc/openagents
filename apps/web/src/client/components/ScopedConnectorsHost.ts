import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  BrowsableResourceItem,
  ConnectorAccessMode,
  ConnectorMountRecord,
  ConnectorScope,
  ConnectorSyncMode,
  ConnectorVisibility,
  OAuthConnectionPublicRecord,
  ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import { ScopedConnectorsSection } from "@openagentsinc/ui/workbench"
import { isDesktopHost, openDesktopExternalUrl } from "../services/DesktopBridge.ts"
import { invokeMobileRpc, isMobileHost } from "../services/MobileBridge.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"

export const ScopedConnectorsHostProps = Schema.Struct({
  scope: ConnectorScope,
  scopeId: Schema.String,
  scopeLabel: Schema.String,
  returnTo: Schema.optional(Schema.String)
})
export type ScopedConnectorsHostProps = typeof ScopedConnectorsHostProps.Type

const LoadResult = UiSchema.TaggedEnum({
  Loaded: {
    connections: Schema.Array(OAuthConnectionPublicRecord),
    mounts: Schema.Array(ConnectorMountRecord),
    inheritedTeamMounts: Schema.Array(ConnectorMountRecord)
  },
  Failed: { message: Schema.String }
})
type LoadResult = typeof LoadResult.Type

const BrowseResult = UiSchema.TaggedEnum({
  Loaded: {
    connectionId: Schema.String,
    items: Schema.Array(BrowsableResourceItem)
  },
  Failed: { message: Schema.String }
})
type BrowseResult = typeof BrowseResult.Type

const MutationResult = UiSchema.TaggedEnum({
  Ok: { notice: Schema.String },
  Failed: { message: Schema.String }
})
type MutationResult = typeof MutationResult.Type

const ScopedConnectorsHostModel = Schema.Struct({
  loadedKey: Schema.String,
  connections: Schema.Array(OAuthConnectionPublicRecord),
  mounts: Schema.Array(ConnectorMountRecord),
  inheritedTeamMounts: Schema.Array(ConnectorMountRecord),
  browsedItems: Schema.Array(BrowsableResourceItem),
  browsingConnectionId: Schema.NullOr(Schema.String),
  loading: Schema.Boolean,
  browsing: Schema.Boolean,
  busyId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const ScopedConnectorsHostMessage = UiSchema.TaggedEnum({
  AutoLoad: { key: Schema.String },
  SettledLoad: { result: LoadResult },
  RequestedStartOAuth: {
    provider: ScopedOAuthProviderKind,
    accessMode: ConnectorAccessMode
  },
  RequestedRevokeConnection: { connectionId: Schema.String },
  RequestedBrowseResources: {
    connectionId: Schema.String,
    parentId: Schema.optional(Schema.String),
    driveId: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String)
  },
  SettledBrowse: { result: BrowseResult },
  RequestedMountFolder: {
    connectionId: Schema.String,
    provider: ScopedOAuthProviderKind,
    alias: Schema.String,
    folderId: Schema.String,
    folderName: Schema.String,
    driveId: Schema.optional(Schema.String),
    visibility: ConnectorVisibility,
    accessMode: ConnectorAccessMode,
    syncMode: ConnectorSyncMode
  },
  RequestedSyncMount: { mountId: Schema.String },
  RequestedUnmount: { mountId: Schema.String },
  RequestedToggleProjectOverride: { teamMountId: Schema.String, enabled: Schema.Boolean },
  RequestedUpdateMountAllowlist: {
    mountId: Schema.String,
    memberPatterns: Schema.Array(Schema.String)
  },
  SettledMutation: { result: MutationResult },
  RequestedRefresh: {}
})
type ScopedConnectorsHostMessage = typeof ScopedConnectorsHostMessage.Type

const extractError = async (res: Response, fallback: string): Promise<string> => {
  try {
    const body = (await res.json()) as { readonly error?: string }
    if (typeof body?.error === "string" && body.error.trim().length > 0) return body.error.trim()
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

const loadScopeData = async (
  scope: ConnectorScope,
  scopeId: string
): Promise<LoadResult> => {
  try {
    const connPromise = defaultApiHttpBoundary.fetch("/api/oauth-connections", {
      credentials: "same-origin",
      cache: "no-store"
    })
    const mountsUrl =
      scope === "project"
        ? `/api/projects/${encodeURIComponent(scopeId)}/effective-connectors`
        : `/api/scopes/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}/connectors`
    const mountsPromise = defaultApiHttpBoundary.fetch(mountsUrl, {
      credentials: "same-origin",
      cache: "no-store"
    })
    const [connRes, mountsRes] = await Promise.all([connPromise, mountsPromise])
    const connBody = connRes.ok
      ? ((await connRes.json()) as { connections?: Array<OAuthConnectionPublicRecord> })
      : { connections: [] }
    if (!mountsRes.ok) {
      return LoadResult.Failed({
        message: await extractError(mountsRes, "Could not load connectors")
      })
    }
    const mountsBody = (await mountsRes.json()) as {
      mounts?: Array<ConnectorMountRecord>
      projectMounts?: Array<ConnectorMountRecord>
      inheritedTeamMounts?: Array<ConnectorMountRecord>
    }
    return LoadResult.Loaded({
      connections: Array.isArray(connBody.connections) ? connBody.connections : [],
      mounts:
        scope === "project"
          ? Array.isArray(mountsBody.projectMounts)
            ? mountsBody.projectMounts
            : []
          : Array.isArray(mountsBody.mounts)
            ? mountsBody.mounts
            : [],
      inheritedTeamMounts: Array.isArray(mountsBody.inheritedTeamMounts)
        ? mountsBody.inheritedTeamMounts
        : []
    })
  } catch (err) {
    return LoadResult.Failed({
      message: err instanceof Error ? err.message : String(err)
    })
  }
}

const openAuthorizeUrl = (authorizeUrl: string) => {
  if (isMobileHost()) {
    void invokeMobileRpc("mobile.openExternal", { url: authorizeUrl }).catch(() => undefined)
  } else if (isDesktopHost()) {
    void openDesktopExternalUrl(authorizeUrl)
  } else if (typeof window !== "undefined") {
    window.location.assign(authorizeUrl)
  }
}

const LoadScopeConnectorsCmd = Command.make(
  "openagents/ScopedConnectorsLoad",
  { args: { scope: ConnectorScope, scopeId: Schema.String }, mode: "switch" },
  ({ scope, scopeId }) =>
    Effect.promise(async () =>
      ScopedConnectorsHostMessage.SettledLoad({ result: await loadScopeData(scope, scopeId) })
    )
)

const StartScopedOAuthCmd = Command.make(
  "openagents/ScopedConnectorsStartOAuth",
  {
    args: {
      provider: ScopedOAuthProviderKind,
      accessMode: ConnectorAccessMode,
      returnTo: Schema.String
    },
    mode: "switch"
  },
  ({ provider, accessMode, returnTo }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/oauth-connections/${encodeURIComponent(provider)}/start`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ ownerScope: "account", accessMode, returnTo })
        })
        if (!res.ok) {
          return ScopedConnectorsHostMessage.SettledMutation({
            result: MutationResult.Failed({
              message: await extractError(res, "OAuth start failed.")
            })
          })
        }
        const data = (await res.json()) as {
          authorizeUrl?: string
          clientConfigured?: boolean
        }
        if (data.clientConfigured === false) {
          return ScopedConnectorsHostMessage.SettledMutation({
            result: MutationResult.Failed({
              message: "Google OAuth not configured."
            })
          })
        }
        if (typeof data.authorizeUrl === "string" && data.authorizeUrl.startsWith("https://")) {
          openAuthorizeUrl(data.authorizeUrl)
          return ScopedConnectorsHostMessage.SettledMutation({
            result: MutationResult.Ok({ notice: "Opening Google Drive…" })
          })
        }
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({ message: "Missing OAuth URL." })
        })
      } catch (err) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        })
      }
    })
)

const RevokeOAuthConnectionCmd = Command.make(
  "openagents/ScopedConnectorsRevoke",
  { args: { connectionId: Schema.String }, mode: "switch" },
  ({ connectionId }) =>
    Effect.promise(async () => {
      const res = await defaultApiHttpBoundary.fetch(`/api/oauth-connections/${encodeURIComponent(connectionId)}`, {
        method: "DELETE",
        credentials: "same-origin"
      })
      if (!res.ok) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: await extractError(res, "Could not disconnect OAuth account")
          })
        })
      }
      return ScopedConnectorsHostMessage.SettledMutation({
        result: MutationResult.Ok({
          notice: "Disconnected. Its folders are off."
        })
      })
    })
)

const BrowseOAuthResourcesCmd = Command.make(
  "openagents/ScopedConnectorsBrowse",
  {
    args: {
      connectionId: Schema.String,
      parentId: Schema.optional(Schema.String),
      driveId: Schema.optional(Schema.String),
      query: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ connectionId, parentId, driveId, query }) =>
    Effect.promise(async () => {
      try {
        const qs = new URLSearchParams()
        if (parentId) qs.set("parentId", parentId)
        if (driveId) qs.set("driveId", driveId)
        if (query) qs.set("q", query)
        const qStr = qs.toString() ? `?${qs.toString()}` : ""
        const res = await defaultApiHttpBoundary.fetch(
          `/api/oauth-connections/${encodeURIComponent(connectionId)}/browse${qStr}`,
          { credentials: "same-origin", cache: "no-store" }
        )
        if (!res.ok) {
          return ScopedConnectorsHostMessage.SettledBrowse({
            result: BrowseResult.Failed({
              message: await extractError(res, "Browse failed.")
            })
          })
        }
        const data = (await res.json()) as { items?: Array<BrowsableResourceItem> }
        return ScopedConnectorsHostMessage.SettledBrowse({
          result: BrowseResult.Loaded({
            connectionId,
            items: Array.isArray(data.items) ? data.items : []
          })
        })
      } catch (err) {
        return ScopedConnectorsHostMessage.SettledBrowse({
          result: BrowseResult.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        })
      }
    })
)

const MountFolderCmd = Command.make(
  "openagents/ScopedConnectorsMount",
  {
    args: {
      scope: ConnectorScope,
      scopeId: Schema.String,
      scopeLabel: Schema.String,
      connectionId: Schema.String,
      provider: ScopedOAuthProviderKind,
      alias: Schema.String,
      folderId: Schema.String,
      folderName: Schema.String,
      driveId: Schema.optional(Schema.String),
      visibility: ConnectorVisibility,
      accessMode: ConnectorAccessMode,
      syncMode: ConnectorSyncMode
    },
    mode: "switch"
  },
  (args) =>
    Effect.promise(async () => {
      const res = await defaultApiHttpBoundary.fetch(
        `/api/scopes/${encodeURIComponent(args.scope)}/${encodeURIComponent(args.scopeId)}/connectors`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            connectionId: args.connectionId,
            provider: args.provider,
            alias: args.alias,
            visibility: args.visibility,
            accessMode: args.accessMode,
            resourceFilter: {
              kind: "google_drive",
              rootFolderId: args.folderId,
              rootFolderName: args.folderName,
              ...(args.driveId ? { driveId: args.driveId } : {}),
              includeSubfolders: true,
              syncMode: args.syncMode
            }
          })
        }
      )
      if (!res.ok) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: await extractError(res, "Could not mount Google Drive folder")
          })
        })
      }
      return ScopedConnectorsHostMessage.SettledMutation({
        result: MutationResult.Ok({
          notice: `Added ${args.folderName}.`
        })
      })
    })
)

const SyncMountCmd = Command.make(
  "openagents/ScopedConnectorsSync",
  { args: { mountId: Schema.String }, mode: "switch" },
  ({ mountId }) =>
    Effect.promise(async () => {
      const res = await defaultApiHttpBoundary.fetch(`/api/connector-mounts/${encodeURIComponent(mountId)}/sync`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: "{}"
      })
      if (!res.ok) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: await extractError(res, "Google Drive sync failed")
          })
        })
      }
      const body = (await res.json()) as { summary?: { syncedCount?: number } }
      return ScopedConnectorsHostMessage.SettledMutation({
        result: MutationResult.Ok({
          notice: `Synced ${body.summary?.syncedCount ?? 0} files from Google Drive.`
        })
      })
    })
)

const UnmountConnectorCmd = Command.make(
  "openagents/ScopedConnectorsUnmount",
  { args: { scope: ConnectorScope, scopeId: Schema.String, mountId: Schema.String }, mode: "switch" },
  ({ scope, scopeId, mountId }) =>
    Effect.promise(async () => {
      const res = await defaultApiHttpBoundary.fetch(
        `/api/scopes/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}/connectors/${encodeURIComponent(mountId)}`,
        { method: "DELETE", credentials: "same-origin" }
      )
      if (!res.ok) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: await extractError(res, "Could not unmount connector")
          })
        })
      }
      return ScopedConnectorsHostMessage.SettledMutation({
        result: MutationResult.Ok({ notice: "Folder removed." })
      })
    })
)

const ToggleProjectOverrideCmd = Command.make(
  "openagents/ScopedConnectorsOverride",
  { args: { projectId: Schema.String, teamMountId: Schema.String, enabled: Schema.Boolean }, mode: "switch" },
  ({ projectId, teamMountId, enabled }) =>
    Effect.promise(async () => {
      const res = await defaultApiHttpBoundary.fetch(
        `/api/projects/${encodeURIComponent(projectId)}/connector-overrides/${encodeURIComponent(teamMountId)}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ enabled })
        }
      )
      if (!res.ok) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: await extractError(res, "Override failed.")
          })
        })
      }
      return ScopedConnectorsHostMessage.SettledMutation({
        result: MutationResult.Ok({
          notice: enabled ? "Folder enabled." : "Folder disabled."
        })
      })
    })
)

const UpdateMountAllowlistCmd = Command.make(
  "openagents/ScopedConnectorsUpdateAllowlist",
  {
    args: {
      scope: ConnectorScope,
      scopeId: Schema.String,
      mountId: Schema.String,
      resourceFilter: Schema.Unknown
    },
    mode: "switch"
  },
  ({ scope, scopeId, mountId, resourceFilter }) =>
    Effect.promise(async () => {
      const res = await defaultApiHttpBoundary.fetch(
        `/api/scopes/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}/connectors/${encodeURIComponent(mountId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ resourceFilter })
        }
      )
      if (!res.ok) {
        return ScopedConnectorsHostMessage.SettledMutation({
          result: MutationResult.Failed({
            message: await extractError(res, "Allowlist update failed.")
          })
        })
      }
      return ScopedConnectorsHostMessage.SettledMutation({
        result: MutationResult.Ok({ notice: "Saved." })
      })
    })
)

export const ScopedConnectorsHost = Html.component({
  name: "ScopedConnectorsHost",
  props: ScopedConnectorsHostProps,
  model: ScopedConnectorsHostModel,
  message: ScopedConnectorsHostMessage,
  restore: (model) => ({
    ...model,
    loadedKey: "",
    loading: false,
    browsing: false,
    busyId: null,
    error: null,
    notice: null
  })
}).make({
  init: () => ({
    loadedKey: "",
    connections: [],
    mounts: [],
    inheritedTeamMounts: [],
    browsedItems: [],
    browsingConnectionId: null,
    loading: false,
    browsing: false,
    busyId: null,
    error: null,
    notice: null
  }),
  subscriptions: ({ props, model }) => {
    const key = `${props.scope}:${props.scopeId}`
    if (!props.scopeId || model.loadedKey === key || model.loading) return []
    return [
      Subscription.make(
        `openagents/ScopedConnectorsAutoLoad/${key}`,
        Stream.callback<ScopedConnectorsHostMessage>((queue) =>
          Effect.sync(() => {
            Queue.offerUnsafe(queue, ScopedConnectorsHostMessage.AutoLoad({ key }))
          })
        )
      )
    ]
  },
  update: {
    AutoLoad: ($, { key }) =>
      $.evolve({ loadedKey: key, loading: true, error: null }).run(
        LoadScopeConnectorsCmd.make({ scope: $.props.scope, scopeId: $.props.scopeId })
      ),

    RequestedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(
        LoadScopeConnectorsCmd.make({ scope: $.props.scope, scopeId: $.props.scopeId })
      ),

    SettledLoad: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ loading: false, error: result.message })
        : $.evolve({
            loading: false,
            connections: [...result.connections],
            mounts: [...result.mounts],
            inheritedTeamMounts: [...result.inheritedTeamMounts],
            error: null
          }),

    RequestedStartOAuth: ($, { provider, accessMode }) => {
      const returnTo =
        $.props.returnTo ??
        (typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}`
          : "/")
      return $.evolve({ busyId: provider, error: null, notice: null }).run(
        StartScopedOAuthCmd.make({ provider, accessMode, returnTo })
      )
    },

    RequestedRevokeConnection: ($, { connectionId }) =>
      $.evolve({ busyId: connectionId, error: null, notice: null }).run(
        RevokeOAuthConnectionCmd.make({ connectionId })
      ),

    RequestedBrowseResources: ($, args) =>
      $.evolve({ browsing: true, browsingConnectionId: args.connectionId, error: null }).run(
        BrowseOAuthResourcesCmd.make(args)
      ),

    SettledBrowse: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ browsing: false, error: result.message })
        : $.evolve({
            browsing: false,
            browsingConnectionId: result.connectionId,
            browsedItems: [...result.items],
            error: null
          }),

    RequestedMountFolder: ($, args) =>
      $.evolve({ busyId: args.connectionId, error: null, notice: null }).run(
        MountFolderCmd.make({
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          scopeLabel: $.props.scopeLabel,
          ...args
        })
      ),

    RequestedSyncMount: ($, { mountId }) =>
      $.evolve({ busyId: mountId, error: null, notice: null }).run(
        SyncMountCmd.make({ mountId })
      ),

    RequestedUnmount: ($, { mountId }) =>
      $.evolve({ busyId: mountId, error: null, notice: null }).run(
        UnmountConnectorCmd.make({
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          mountId
        })
      ),

    RequestedToggleProjectOverride: ($, { teamMountId, enabled }) =>
      $.evolve({ busyId: teamMountId, error: null, notice: null }).run(
        ToggleProjectOverrideCmd.make({
          projectId: $.props.scopeId,
          teamMountId,
          enabled
        })
      ),

    RequestedUpdateMountAllowlist: ($, { mountId, memberPatterns }) => {
      const target = $.model.mounts.find((m) => m.mountId === mountId)
      const baseFilter =
        target && target.resourceFilter.kind === "generic"
          ? target.resourceFilter
          : { kind: "generic" as const }
      const nextAllowlist =
        memberPatterns.length > 0
          ? { ...(baseFilter.roleToolAllowlist ?? {}), member: [...memberPatterns] }
          : undefined
      const resourceFilter = {
        ...baseFilter,
        ...(nextAllowlist ? { roleToolAllowlist: nextAllowlist } : { roleToolAllowlist: undefined })
      }
      return $.evolve({ busyId: mountId, error: null, notice: null }).run(
        UpdateMountAllowlistCmd.make({
          scope: $.props.scope,
          scopeId: $.props.scopeId,
          mountId,
          resourceFilter
        })
      )
    },

    SettledMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ busyId: null, error: result.message })
        : $.evolve({ busyId: null, notice: result.notice, error: null, loading: true }).run(
            LoadScopeConnectorsCmd.make({ scope: $.props.scope, scopeId: $.props.scopeId })
          )
  },
  view: (h, model) => {
    const props = h.props
    return ScopedConnectorsSection(h, {
      key: `scoped-connectors-${props.scope}-${props.scopeId}`,
      props: {
        scope: props.scope,
        scopeId: props.scopeId,
        scopeLabel: props.scopeLabel,
        connections: [...model.connections],
        mounts: [...model.mounts],
        inheritedTeamMounts: [...model.inheritedTeamMounts],
        browsedItems: [...model.browsedItems],
        browsingConnectionId: model.browsingConnectionId,
        loading: model.loading,
        browsing: model.browsing,
        busyId: model.busyId,
        error: model.error,
        notice: model.notice
      },
      onEmit: {
        RequestedStartOAuth: (args) => ScopedConnectorsHostMessage.RequestedStartOAuth(args),
        RequestedRevokeConnection: (args) =>
          ScopedConnectorsHostMessage.RequestedRevokeConnection(args),
        RequestedBrowseResources: (args) =>
          ScopedConnectorsHostMessage.RequestedBrowseResources(args),
        RequestedMountFolder: (args) => ScopedConnectorsHostMessage.RequestedMountFolder(args),
        RequestedSyncMount: (args) => ScopedConnectorsHostMessage.RequestedSyncMount(args),
        RequestedUnmount: (args) => ScopedConnectorsHostMessage.RequestedUnmount(args),
        RequestedToggleProjectOverride: (args) =>
          ScopedConnectorsHostMessage.RequestedToggleProjectOverride(args),
        RequestedUpdateMountAllowlist: (args) =>
          ScopedConnectorsHostMessage.RequestedUpdateMountAllowlist(args),
        RequestedRefresh: () => ScopedConnectorsHostMessage.RequestedRefresh()
      }
    })
  }
})
