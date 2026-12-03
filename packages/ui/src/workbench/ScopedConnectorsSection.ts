import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  BrowsableResourceItem,
  ConnectorAccessMode,
  ConnectorMountRecord,
  ConnectorScope,
  ConnectorSyncMode,
  ConnectorVisibility,
  OAuthConnectionPublicRecord,
  ScopedOAuthProviderKind,
  validateConnectorMountPolicy
} from "@openagentsinc/shared/scoped-connectors.ts"
import { Icon } from "../icons/index.ts"
import {
  Alert,
  Badge,
  Button,
  EmptyMessage,
  Input,
  SegmentedControl
} from "../primitives/index.ts"

export const ScopedConnectorsSectionProps = Schema.Struct({
  scope: ConnectorScope,
  scopeId: Schema.String,
  scopeLabel: Schema.String,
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
export type ScopedConnectorsSectionProps = typeof ScopedConnectorsSectionProps.Type

export const ScopedConnectorsSectionModel = Schema.Struct({
  mountFormOpen: Schema.Boolean,
  selectedConnectionId: Schema.String,
  folderId: Schema.String,
  folderName: Schema.String,
  driveId: Schema.String,
  alias: Schema.String,
  visibility: ConnectorVisibility,
  accessMode: ConnectorAccessMode,
  syncMode: ConnectorSyncMode,
  browseQuery: Schema.String,
  browseParentId: Schema.String,
  browseDriveId: Schema.String,
  localError: Schema.NullOr(Schema.String)
})
export type ScopedConnectorsSectionModel = typeof ScopedConnectorsSectionModel.Type

export const ScopedConnectorsSectionMessage = UiSchema.TaggedEnum({
  ClickedConnectProvider: { provider: ScopedOAuthProviderKind },
  ClickedRevokeConnection: { connectionId: Schema.String },
  ClickedOpenMountForm: { connectionId: Schema.optional(Schema.String) },
  ClickedCloseMountForm: {},
  PickedConnection: { connectionId: Schema.String },
  UpdatedFolderId: { value: Schema.String },
  UpdatedFolderName: { value: Schema.String },
  UpdatedAlias: { value: Schema.String },
  PickedVisibility: { value: Schema.String },
  PickedAccessMode: { value: Schema.String },
  PickedSyncMode: { value: Schema.String },
  UpdatedBrowseQuery: { value: Schema.String },
  ClickedBrowseRoot: {},
  ClickedBrowseSearch: {},
  ClickedEnterFolder: { item: BrowsableResourceItem },
  ClickedSelectFolder: { item: BrowsableResourceItem },
  SubmittedMountForm: {},
  ClickedSyncMount: { mountId: Schema.String },
  ClickedUnmount: { mountId: Schema.String },
  ClickedToggleProjectOverride: { teamMountId: Schema.String, enabled: Schema.Boolean },
  ClickedRefresh: {}
})
export type ScopedConnectorsSectionMessage = typeof ScopedConnectorsSectionMessage.Type

export const ScopedConnectorsSectionEvents = UiSchema.TaggedEnum({
  RequestedStartOAuth: {
    provider: ScopedOAuthProviderKind,
    accessMode: ConnectorAccessMode
  },
  RequestedRevokeConnection: {
    connectionId: Schema.String
  },
  RequestedBrowseResources: {
    connectionId: Schema.String,
    parentId: Schema.optional(Schema.String),
    driveId: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String)
  },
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
  RequestedSyncMount: {
    mountId: Schema.String
  },
  RequestedUnmount: {
    mountId: Schema.String
  },
  RequestedToggleProjectOverride: {
    teamMountId: Schema.String,
    enabled: Schema.Boolean
  },
  RequestedRefresh: {}
})
export type ScopedConnectorsSectionEvents = typeof ScopedConnectorsSectionEvents.Type

const visibilityColor = (v: ConnectorVisibility): "secondary" | "info" | "success" => {
  switch (v) {
    case "private":
      return "secondary"
    case "team":
      return "info"
    case "public":
      return "success"
  }
}

const accessLabel = (mode: ConnectorAccessMode): string => {
  switch (mode) {
    case "read_write":
      return "Read & Write"
    case "approval_gated_write":
      return "Approval Write"
    case "read_only":
      return "Read-only"
  }
}

export const ScopedConnectorsSection = Html.component({
  name: "ScopedConnectorsSection",
  props: ScopedConnectorsSectionProps,
  model: ScopedConnectorsSectionModel,
  message: ScopedConnectorsSectionMessage,
  events: ScopedConnectorsSectionEvents,
  restore: (model) => ({ ...model, localError: null })
}).make({
  init: ({ props }) => ({
    mountFormOpen: false,
    selectedConnectionId: props.connections[0]?.connectionId ?? "",
    folderId: "",
    folderName: "",
    driveId: "",
    alias: "",
    visibility: props.scope === "account" ? ("private" as const) : ("team" as const),
    accessMode: "read_write" as const,
    syncMode: "bidirectional" as const,
    browseQuery: "",
    browseParentId: "",
    browseDriveId: "",
    localError: null
  }),
  update: {
    ClickedConnectProvider: ($, { provider }) =>
      $.evolve({ localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedStartOAuth({
          provider,
          accessMode: $.model.accessMode
        })
      ),

    ClickedRevokeConnection: ($, { connectionId }) =>
      $.evolve({ localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedRevokeConnection({ connectionId })
      ),

    ClickedOpenMountForm: ($, { connectionId }) => {
      const targetConn =
        connectionId ??
        ($.model.selectedConnectionId || $.props.connections[0]?.connectionId || "")
      const next = $.evolve({
        mountFormOpen: true,
        selectedConnectionId: targetConn,
        localError: null
      })
      return targetConn
        ? next.emit(
            ScopedConnectorsSectionEvents.RequestedBrowseResources({
              connectionId: targetConn
            })
          )
        : next
    },

    ClickedCloseMountForm: ($) => $.evolve({ mountFormOpen: false, localError: null }),

    PickedConnection: ($, { connectionId }) =>
      $.evolve({
        selectedConnectionId: connectionId,
        browseParentId: "",
        browseDriveId: "",
        localError: null
      }).emit(
        ScopedConnectorsSectionEvents.RequestedBrowseResources({ connectionId })
      ),

    UpdatedFolderId: ($, { value }) => $.evolve({ folderId: value, localError: null }),
    UpdatedFolderName: ($, { value }) => $.evolve({ folderName: value, localError: null }),
    UpdatedAlias: ($, { value }) => $.evolve({ alias: value, localError: null }),

    PickedVisibility: ($, { value }) => {
      const visibility: ConnectorVisibility =
        value === "public" || value === "team" ? value : "private"
      return $.evolve({
        visibility,
        accessMode: visibility === "public" ? ("read_only" as const) : $.model.accessMode,
        localError: null
      })
    },

    PickedAccessMode: ($, { value }) => {
      const accessMode: ConnectorAccessMode =
        value === "read_only" || value === "approval_gated_write" ? value : "read_write"
      return $.evolve({ accessMode, localError: null })
    },

    PickedSyncMode: ($, { value }) => {
      const syncMode: ConnectorSyncMode =
        value === "pull_only" || value === "mcp_only" ? value : "bidirectional"
      return $.evolve({ syncMode, localError: null })
    },

    UpdatedBrowseQuery: ($, { value }) => $.evolve({ browseQuery: value }),

    ClickedBrowseRoot: ($) => {
      const cid = $.model.selectedConnectionId || $.props.connections[0]?.connectionId || ""
      if (!cid) return $.model
      return $.evolve({ browseParentId: "", browseDriveId: "", browseQuery: "" }).emit(
        ScopedConnectorsSectionEvents.RequestedBrowseResources({ connectionId: cid })
      )
    },

    ClickedBrowseSearch: ($) => {
      const cid = $.model.selectedConnectionId || $.props.connections[0]?.connectionId || ""
      if (!cid) return $.model
      return $.evolve({ localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedBrowseResources({
          connectionId: cid,
          ...( $.model.browseQuery.trim() ? { query: $.model.browseQuery.trim() } : {} )
        })
      )
    },

    ClickedEnterFolder: ($, { item }) => {
      const cid = $.model.selectedConnectionId || $.props.connections[0]?.connectionId || ""
      if (!cid) return $.model
      const nextDriveId = item.kind === "drive" ? item.id : item.driveId ?? $.model.browseDriveId
      const nextParentId = item.kind === "drive" ? "" : item.id
      return $.evolve({
        browseParentId: nextParentId,
        browseDriveId: nextDriveId
      }).emit(
        ScopedConnectorsSectionEvents.RequestedBrowseResources({
          connectionId: cid,
          ...(nextParentId ? { parentId: nextParentId } : {}),
          ...(nextDriveId ? { driveId: nextDriveId } : {})
        })
      )
    },

    ClickedSelectFolder: ($, { item }) => {
      const slug = item.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
      return $.evolve({
        folderId: item.id,
        folderName: item.name,
        driveId: item.driveId ?? (item.kind === "drive" ? item.id : ""),
        alias: $.model.alias.trim().length > 0 ? $.model.alias : slug || "gdrive-folder",
        localError: null
      })
    },

    SubmittedMountForm: ($) => {
      const cid = $.model.selectedConnectionId || $.props.connections[0]?.connectionId || ""
      if (!cid) {
        return $.evolve({ localError: "Connect a Google Drive account first." })
      }
      const folderId = $.model.folderId.trim()
      const folderName = $.model.folderName.trim() || folderId
      const alias = $.model.alias.trim() || folderName
      const policy = validateConnectorMountPolicy({
        targetScope: $.props.scope,
        visibility: $.model.visibility,
        accessMode: $.model.accessMode,
        resourceFilter: {
          kind: "google_drive",
          rootFolderId: folderId,
          rootFolderName: folderName,
          ...( $.model.driveId.trim() ? { driveId: $.model.driveId.trim() } : {} ),
          includeSubfolders: true,
          syncMode: $.model.syncMode
        }
      })
      if (!policy.ok) {
        return $.evolve({ localError: policy.error ?? "Invalid connector mount configuration." })
      }
      return $.evolve({ mountFormOpen: false, localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedMountFolder({
          connectionId: cid,
          provider: "google_drive",
          alias,
          folderId,
          folderName,
          ...( $.model.driveId.trim() ? { driveId: $.model.driveId.trim() } : {} ),
          visibility: $.model.visibility,
          accessMode: $.model.accessMode,
          syncMode: $.model.syncMode
        })
      )
    },

    ClickedSyncMount: ($, { mountId }) =>
      $.evolve({ localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedSyncMount({ mountId })
      ),

    ClickedUnmount: ($, { mountId }) =>
      $.evolve({ localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedUnmount({ mountId })
      ),

    ClickedToggleProjectOverride: ($, { teamMountId, enabled }) =>
      $.evolve({ localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedToggleProjectOverride({ teamMountId, enabled })
      ),

    ClickedRefresh: ($) =>
      $.evolve({ localError: null }).emit(ScopedConnectorsSectionEvents.RequestedRefresh())
  },
  view: (h, model) => {
    const props = h.props
    const activeConnections = props.connections.filter((c) => c.status === "connected")
    const effectiveError = model.localError ?? props.error

    const renderMountCard = (mount: ConnectorMountRecord, isInherited: boolean) => {
      const busy = props.busyId === mount.mountId
      const folderLabel =
        mount.resourceFilter.kind === "google_drive"
          ? mount.resourceFilter.rootFolderName
          : mount.resourceFilter.resourceName ?? mount.alias
      const syncModeLabel =
        mount.resourceFilter.kind === "google_drive" ? mount.resourceFilter.syncMode : "mcp_only"
      const isDisabled = !mount.enabled || mount.overriddenDisabled === true

      return h.div
        .key(`mount-${mount.mountId}-${isInherited ? "inh" : "own"}`)
        .attrs({
          "data-testid": `scoped-mount-card-${mount.mountId}`,
          "data-mount-alias": mount.alias,
          "data-mount-inherited": String(isInherited)
        })
        .class("flex flex-wrap items-center justify-between gap-3 rounded-lg border border-default bg-surface p-3")
        .children(
          h.div.class("flex min-w-0 flex-1 flex-col gap-1").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              Icon(h, { name: "folder", size: 15, className: "text-secondary" }),
              h.span.class("text-sm font-medium text-primary").children(mount.displayName),
              Badge(h, {
                color: visibilityColor(mount.visibility),
                variant: "soft",
                size: "sm",
                children: mount.visibility
              }),
              Badge(h, {
                color: mount.accessMode === "read_write" ? "info" : "secondary",
                variant: "outline",
                size: "sm",
                children: accessLabel(mount.accessMode)
              }),
              isInherited && mount.inheritedFromTeamName
                ? Badge(h, {
                    color: "info",
                    variant: "soft",
                    size: "sm",
                    children: `Inherited from ${mount.inheritedFromTeamName}`
                  })
                : null,
              isDisabled
                ? Badge(h, {
                    color: "warning",
                    variant: "soft",
                    size: "sm",
                    children: "Disabled"
                  })
                : null
            ),
            h.div.class("flex flex-wrap items-center gap-2 text-xs text-tertiary").children(
              h.span(`Folder: ${folderLabel}`),
              h.span("·"),
              h.span(`Sync: ${syncModeLabel}`),
              mount.syncedFileCount !== undefined
                ? h.span(`· ${mount.syncedFileCount} synced files`)
                : null,
              mount.accountLabel ? h.span(`· ${mount.accountLabel}`) : null
            )
          ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              disabled: busy || isDisabled,
              loading: busy,
              attrs: { "data-testid": `scoped-mount-sync-btn-${mount.mountId}` },
              onClick: ScopedConnectorsSectionMessage.ClickedSyncMount({ mountId: mount.mountId }),
              children: "Sync now"
            }),
            isInherited
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: busy,
                  attrs: { "data-testid": `scoped-mount-override-btn-${mount.mountId}` },
                  onClick: ScopedConnectorsSectionMessage.ClickedToggleProjectOverride({
                    teamMountId: mount.mountId,
                    enabled: mount.overriddenDisabled === true
                  }),
                  children: mount.overriddenDisabled ? "Enable for project" : "Disable for project"
                })
              : Button(h, {
                  color: "danger",
                  variant: "ghost",
                  size: "xs",
                  disabled: busy,
                  attrs: { "data-testid": `scoped-mount-unmount-btn-${mount.mountId}` },
                  onClick: ScopedConnectorsSectionMessage.ClickedUnmount({ mountId: mount.mountId }),
                  children: "Unmount"
                })
          )
        )
    }

    return h.section
      .attrs({
        "data-testid": `scoped-connectors-section-${props.scope}`,
        "data-scope": props.scope,
        "data-scope-id": props.scopeId
      })
      .class("flex flex-col gap-3 rounded-xl border border-default bg-surface p-4")
      .children(
        // Header
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex flex-col gap-0.5").children(
            h.h3.class("text-sm font-semibold text-primary").children(
              props.scope === "team"
                ? `Google Drive & OAuth Connectors (${props.scopeLabel})`
                : props.scope === "project"
                  ? "Google Drive & Scoped OAuth Mounts"
                  : "Personal OAuth Connections & Mounts"
            ),
            h.p.class("text-xs text-secondary").children(
              props.scope === "team"
                ? "Connect a Google Drive folder to this team. Every project in this team automatically inherits read-write MCP access and synced files."
                : props.scope === "project"
                  ? "Mounts inherited from the parent team plus mounts attached directly to this project."
                  : "Connect your third-party OAuth accounts once, then mount specific folders to teams or projects."
            )
          ),
          h.div.class("flex flex-wrap items-center gap-2").children(
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": `connect-gdrive-btn-${props.scope}` },
              onClick: ScopedConnectorsSectionMessage.ClickedConnectProvider({
                provider: "google_drive"
              }),
              children: "Connect Google Drive"
            }),
            activeConnections.length > 0
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": `open-mount-folder-btn-${props.scope}` },
                  onClick: ScopedConnectorsSectionMessage.ClickedOpenMountForm({}),
                  children: "Mount Drive Folder"
                })
              : null,
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: props.loading,
              onClick: ScopedConnectorsSectionMessage.ClickedRefresh(),
              children: "Refresh"
            })
          )
        ),

        effectiveError
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: effectiveError,
              attrs: { "data-testid": "scoped-connectors-error" }
            })
          : null,

        props.notice
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: props.notice,
              attrs: { "data-testid": "scoped-connectors-notice" }
            })
          : null,

        // Connected Google accounts summary
        activeConnections.length > 0
          ? h.div.class("flex flex-wrap items-center gap-2 rounded-lg border border-subtle bg-subtle/40 px-3 py-2").children(
              h.span.class("text-xs font-medium text-secondary").children("Connected accounts:"),
              ...activeConnections.map((conn) =>
                h.div
                  .key(`conn-${conn.connectionId}`)
                  .class("inline-flex items-center gap-1.5 rounded-md border border-default bg-surface px-2 py-0.5 text-xs")
                  .children(
                    h.span.class("font-medium text-primary").children(conn.accountLabel),
                    Badge(h, { color: "success", variant: "soft", size: "sm", children: conn.provider }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      onClick: ScopedConnectorsSectionMessage.ClickedOpenMountForm({
                        connectionId: conn.connectionId
                      }),
                      children: "Pick folder"
                    }),
                    Button(h, {
                      color: "danger",
                      variant: "ghost",
                      size: "xs",
                      onClick: ScopedConnectorsSectionMessage.ClickedRevokeConnection({
                        connectionId: conn.connectionId
                      }),
                      children: "Disconnect"
                    })
                  )
              )
            )
          : null,

        // Mount Folder Form + Inline Folder Browser
        model.mountFormOpen
          ? h.div
              .attrs({ "data-testid": "mount-gdrive-folder-form" })
              .class("flex flex-col gap-3 rounded-lg border border-default bg-subtle/30 p-3")
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.span.class("text-xs font-semibold text-primary").children(
                    `Mount Google Drive Folder to ${props.scopeLabel}`
                  ),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    onClick: ScopedConnectorsSectionMessage.ClickedCloseMountForm(),
                    children: "Cancel"
                  })
                ),

                // Folder Browser
                h.div.class("flex flex-col gap-2 rounded-md border border-subtle bg-surface p-2.5").children(
                  h.div.class("flex flex-wrap items-center gap-2").children(
                    Input(h, {
                      value: model.browseQuery,
                      placeholder: "Search Google Drive folders…",
                      size: "sm",
                      onInput: (value) => ScopedConnectorsSectionMessage.UpdatedBrowseQuery({ value })
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      loading: props.browsing,
                      onClick: ScopedConnectorsSectionMessage.ClickedBrowseSearch(),
                      children: "Search"
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      onClick: ScopedConnectorsSectionMessage.ClickedBrowseRoot(),
                      children: "Top level"
                    })
                  ),
                  props.browsedItems.length > 0
                    ? h.div.class("flex max-h-44 flex-col gap-1 overflow-y-auto").children(
                        ...props.browsedItems.map((item) =>
                          h.div
                            .key(`browse-${item.id}`)
                            .class("flex items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-subtle")
                            .children(
                              h.span.class("truncate text-primary").children(
                                `${item.kind === "drive" ? "[Shared Drive] " : ""}${item.name}`
                              ),
                              h.div.class("flex items-center gap-1").children(
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "xs",
                                  onClick: ScopedConnectorsSectionMessage.ClickedEnterFolder({ item }),
                                  children: "Open"
                                }),
                                Button(h, {
                                  color: "primary",
                                  variant: "soft",
                                  size: "xs",
                                  onClick: ScopedConnectorsSectionMessage.ClickedSelectFolder({ item }),
                                  children: "Select"
                                })
                              )
                            )
                        )
                      )
                    : h.span.class("text-xs text-tertiary").children(
                        props.browsing
                          ? "Loading Google Drive folders…"
                          : "Browse above or paste a Google Drive folder ID below."
                      )
                ),

                // Folder ID / Name / Alias inputs
                h.div.class("grid grid-cols-1 gap-2 sm:grid-cols-3").children(
                  Input(h, {
                    value: model.folderId,
                    placeholder: "Google Drive Folder ID (e.g. 1AbC...)",
                    size: "sm",
                    attrs: { "data-testid": "mount-folder-id-input" },
                    onInput: (value) => ScopedConnectorsSectionMessage.UpdatedFolderId({ value })
                  }),
                  Input(h, {
                    value: model.folderName,
                    placeholder: "Folder Display Name",
                    size: "sm",
                    attrs: { "data-testid": "mount-folder-name-input" },
                    onInput: (value) => ScopedConnectorsSectionMessage.UpdatedFolderName({ value })
                  }),
                  Input(h, {
                    value: model.alias,
                    placeholder: "Alias (e.g. team-docs)",
                    size: "sm",
                    attrs: { "data-testid": "mount-alias-input" },
                    onInput: (value) => ScopedConnectorsSectionMessage.UpdatedAlias({ value })
                  })
                ),

                // Visibility, Access Mode, Sync Mode selectors
                h.div.class("flex flex-wrap items-center gap-3").children(
                  props.scope !== "account"
                    ? SegmentedControl(h, {
                        key: `mount-visibility-${props.scope}-${props.scopeId}`,
                        value: model.visibility,
                        size: "sm",
                        ariaLabel: "Mount visibility",
                        options: [
                          { value: "team", label: "Team" },
                          { value: "private", label: "Private" },
                          { value: "public", label: "Public (RO)" }
                        ],
                        onChange: (value) => ScopedConnectorsSectionMessage.PickedVisibility({ value })
                      })
                    : null,
                  SegmentedControl(h, {
                    key: `mount-access-mode-${props.scope}-${props.scopeId}`,
                    value: model.accessMode,
                    size: "sm",
                    ariaLabel: "Mount access mode",
                    options:
                      model.visibility === "public"
                        ? [{ value: "read_only", label: "Read-only" }]
                        : [
                            { value: "read_write", label: "Read & Write" },
                            { value: "approval_gated_write", label: "Approval Write" },
                            { value: "read_only", label: "Read-only" }
                          ],
                    onChange: (value) => ScopedConnectorsSectionMessage.PickedAccessMode({ value })
                  }),
                  SegmentedControl(h, {
                    key: `mount-sync-mode-${props.scope}-${props.scopeId}`,
                    value: model.syncMode,
                    size: "sm",
                    ariaLabel: "Mount sync mode",
                    options: [
                      { value: "bidirectional", label: "Live MCP + 2-Way Sync" },
                      { value: "pull_only", label: "Pull Sync" },
                      { value: "mcp_only", label: "MCP Only" }
                    ],
                    onChange: (value) => ScopedConnectorsSectionMessage.PickedSyncMode({ value })
                  })
                ),

                h.div.class("flex justify-end gap-2").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "submit-mount-folder-btn" },
                    onClick: ScopedConnectorsSectionMessage.SubmittedMountForm(),
                    children: "Mount Folder"
                  })
                )
              )
          : null,

        // Inherited Team Mounts (Project scope only)
        props.scope === "project" && props.inheritedTeamMounts.length > 0
          ? h.div
              .attrs({ "data-testid": "inherited-team-mounts-list" })
              .class("flex flex-col gap-2")
              .children(
                h.span.class("text-xs font-medium uppercase tracking-wider text-tertiary").children(
                  "Inherited from Team"
                ),
                ...props.inheritedTeamMounts.map((m) => renderMountCard(m, true))
              )
          : null,

        // Direct Mounts
        props.mounts.length > 0
          ? h.div
              .attrs({ "data-testid": "direct-scoped-mounts-list" })
              .class("flex flex-col gap-2")
              .children(
                props.scope === "project"
                  ? h.span.class("text-xs font-medium uppercase tracking-wider text-tertiary").children(
                      "Project Mounts"
                    )
                  : null,
                ...props.mounts.map((m) => renderMountCard(m, false))
              )
          : props.inheritedTeamMounts.length === 0
            ? EmptyMessage(h, {
                title: "No Google Drive folders mounted yet",
                description:
                  props.scope === "team"
                    ? "Click Connect Google Drive above, then pick a folder to share across every project in this team."
                    : "Mount a Google Drive folder here or inherit one from your team."
              })
            : null
      )
  }
})
