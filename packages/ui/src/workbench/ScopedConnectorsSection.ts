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
  parseToolPatternList,
  ScopedOAuthProviderKind,
  validateConnectorMountPolicy
} from "@openagentsinc/shared/scoped-connectors.ts"
import {
  Button,
  Input,
  MoreMenu,
  SegmentedControl
} from "../primitives/index.ts"
import { RowList } from "../Row.ts"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "./SettingsSection.ts"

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
  localError: Schema.NullOr(Schema.String),
  /** Active custom_mcp mount whose member tool allowlist is being edited. */
  editingAllowlistMountId: Schema.NullOr(Schema.String),
  allowlistMemberDraft: Schema.String,
  /** The open `Advanced` folds. */
  advancedOpen: Schema.Array(Schema.String)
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
  ClickedEditAllowlist: { mountId: Schema.String, initialCsv: Schema.String },
  ClickedCancelAllowlist: {},
  UpdatedAllowlistDraft: { value: Schema.String },
  SubmittedAllowlist: {},
  ClickedRefresh: {},
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean }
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
  RequestedUpdateMountAllowlist: {
    mountId: Schema.String,
    memberPatterns: Schema.Array(Schema.String)
  },
  RequestedRefresh: {}
})
export type ScopedConnectorsSectionEvents = typeof ScopedConnectorsSectionEvents.Type

const accessLabel = (mode: ConnectorAccessMode): string => {
  switch (mode) {
    case "read_write":
      return "Read and write"
    case "approval_gated_write":
      return "Writes need approval"
    case "read_only":
      return "Read only"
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
    localError: null,
    editingAllowlistMountId: null,
    allowlistMemberDraft: "",
    advancedOpen: []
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
        return $.evolve({ localError: "Connect Google Drive first." })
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

    ClickedEditAllowlist: ($, { mountId, initialCsv }) =>
      $.evolve({
        editingAllowlistMountId: mountId,
        allowlistMemberDraft: initialCsv,
        localError: null
      }),

    ClickedCancelAllowlist: ($) =>
      $.evolve({ editingAllowlistMountId: null, allowlistMemberDraft: "", localError: null }),

    UpdatedAllowlistDraft: ($, { value }) => $.evolve({ allowlistMemberDraft: value }),

    SubmittedAllowlist: ($) => {
      const mountId = $.model.editingAllowlistMountId
      if (!mountId) return $.model
      const memberPatterns = [...parseToolPatternList($.model.allowlistMemberDraft)]
      return $.evolve({ editingAllowlistMountId: null, localError: null }).emit(
        ScopedConnectorsSectionEvents.RequestedUpdateMountAllowlist({
          mountId,
          memberPatterns
        })
      )
    },

    ClickedRefresh: ($) =>
      $.evolve({ localError: null }).emit(ScopedConnectorsSectionEvents.RequestedRefresh()),

    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) })
  },
  view: (h, model) => {
    const props = h.props
    const activeConnections = props.connections.filter((c) => c.status === "connected")
    const effectiveError = model.localError ?? props.error
    const needsLogin = props.connections.some((c) => c.status === "expired" || c.status === "error")
    const onToggleAdvanced = (id: string, open: boolean) =>
      ScopedConnectorsSectionMessage.ToggledAdvanced({ id, open })
    const sectionFold = `scoped-${props.scope}-${props.scopeId}`
    const mountFold = `scoped-mount-${props.scope}-${props.scopeId}`
    const scopeHint =
      props.scope === "team"
        ? "Every project in this team gets these folders."
        : props.scope === "project"
          ? "This project also gets its team's folders."
          : "Connect once, then share folders with teams or projects."

    const mountRow = (mount: ConnectorMountRecord, isInherited: boolean) => {
      const busy = props.busyId === mount.mountId
      const folderLabel =
        mount.resourceFilter.kind === "google_drive" || mount.resourceFilter.kind === "dropbox"
          ? mount.resourceFilter.rootFolderName
          : mount.resourceFilter.resourceName ?? mount.alias
      const isDisabled = !mount.enabled || mount.overriddenDisabled === true
      const files = mount.syncedFileCount !== undefined ? `, ${mount.syncedFileCount} files` : ""
      const isCustomMcp = mount.provider === "custom_mcp"
      const memberPatterns =
        mount.resourceFilter.kind === "generic" && mount.resourceFilter.roleToolAllowlist?.["member"]
          ? mount.resourceFilter.roleToolAllowlist["member"]
          : []
      const policySummary =
        isCustomMcp && memberPatterns.length > 0
          ? `Member tools: ${memberPatterns.join(", ")}`
          : null
      return SettingsRow(h, {
        key: `mount-${mount.mountId}-${isInherited ? "inh" : "own"}`,
        testId: `scoped-mount-card-${mount.mountId}`,
        ring: busy || mount.syncStatus === "syncing"
          ? { state: "working" }
          : mount.syncStatus === "error" || mount.syncError !== undefined
            ? { state: "semantic", tone: "alert", label: "Sync failed" }
            : isDisabled
              ? { label: "Off" }
              : { state: "semantic", tone: "ok", label: "On" },
        pair: {
          primary: mount.displayName,
          muted: policySummary
            ?? (isInherited && mount.inheritedFromTeamName
              ? mount.inheritedFromTeamName
              : accessLabel(mount.accessMode))
        },
        hint: {
          id: `scoped-mount-hint-${mount.mountId}`,
          name: isCustomMcp ? "MCP Server" : "Folder",
          sentence: mount.syncStatus === "error" || mount.syncError !== undefined
            ? `${folderLabel}: the last sync failed.`
            : `${folderLabel}${files}.`
        },
        control: MoreMenu(h, {
          key: `scoped-mount-more-${mount.mountId}`,
          label: `${mount.displayName} actions`,
          align: "end",
          testId: `scoped-mount-more-${mount.mountId}`,
          disabled: busy,
          items: [
            ...(isCustomMcp && !isInherited
              ? [
                {
                  value: "tool_policy",
                  label: "Role tool allowlist",
                  icon: "settings" as const,
                  testId: `scoped-mount-policy-btn-${mount.mountId}`
                }
              ]
              : []),
            {
              value: "sync",
              label: "Sync",
              icon: "refresh",
              disabled: isDisabled,
              testId: `scoped-mount-sync-btn-${mount.mountId}`
            },
            isInherited
              ? {
                value: "override",
                label: "Use here",
                checked: mount.overriddenDisabled !== true,
                testId: `scoped-mount-override-btn-${mount.mountId}`
              }
              : {
                value: "unmount",
                label: "Remove",
                icon: "trash",
                danger: true,
                testId: `scoped-mount-unmount-btn-${mount.mountId}`
              }
          ],
          onPick: (value) =>
            value === "tool_policy"
              ? ScopedConnectorsSectionMessage.ClickedEditAllowlist({
                mountId: mount.mountId,
                initialCsv: memberPatterns.join(", ")
              })
              : value === "sync"
                ? ScopedConnectorsSectionMessage.ClickedSyncMount({ mountId: mount.mountId })
                : value === "override"
                  ? ScopedConnectorsSectionMessage.ClickedToggleProjectOverride({
                    teamMountId: mount.mountId,
                    enabled: mount.overriddenDisabled === true
                  })
                  : value === "unmount"
                    ? ScopedConnectorsSectionMessage.ClickedUnmount({ mountId: mount.mountId })
                    : undefined
        })
      })
    }

    const connectionRows = activeConnections.length > 0
      ? activeConnections.map((conn, index) =>
        SettingsRow(h, {
          key: `conn-${conn.connectionId}`,
          ring: { state: "semantic", tone: "ok" },
          title: conn.accountLabel,
          ...(index === 0 ? { hint: { id: `scoped-hint-${sectionFold}`, sentence: scopeHint } } : {}),
          control: Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: index === 0 ? { "data-testid": `open-mount-folder-btn-${props.scope}` } : {},
            onClick: ScopedConnectorsSectionMessage.ClickedOpenMountForm({
              connectionId: conn.connectionId
            }),
            children: "Add folder"
          })
        })
      )
      : [
        SettingsRow(h, {
          key: "conn-none",
          ring: needsLogin ? { state: "semantic", tone: "warn", label: "Needs login" } : { label: "Off" },
          label: "Google Drive",
          hint: { id: `scoped-hint-${sectionFold}`, sentence: scopeHint },
          control: Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: { "data-testid": `connect-gdrive-btn-${props.scope}` },
            onClick: ScopedConnectorsSectionMessage.ClickedConnectProvider({
              provider: "google_drive"
            }),
            children: needsLogin ? "Log in" : "Connect"
          })
        })
      ]

    const inheritedRows = props.scope === "project"
      ? props.inheritedTeamMounts.map((m) => mountRow(m, true))
      : []
    const directRows = props.mounts.map((m) => mountRow(m, false))

    const mountForm = model.mountFormOpen
      ? h.div
        .attrs({ "data-testid": "mount-gdrive-folder-form" })
        .class("oa-settings-fields")
        .children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.div.class("min-w-0 flex-1").children(
              Input(h, {
                value: model.browseQuery,
                placeholder: "Search folders",
                size: "sm",
                ariaLabel: "Search folders",
                onInput: (value) => ScopedConnectorsSectionMessage.UpdatedBrowseQuery({ value })
              })
            ),
            Button(h, {
              color: "secondary",
              variant: "ghost",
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
            ? h.div.class("flex max-h-44 flex-col overflow-y-auto").children(
              RowList(h, {
                label: "Folders",
                children: props.browsedItems.map((item) =>
                  SettingsRow(h, {
                    key: `browse-${item.id}`,
                    icon: item.kind === "drive" ? "database" : "folder",
                    title: item.name,
                    selected: model.folderId === item.id,
                    onSelect: ScopedConnectorsSectionMessage.ClickedSelectFolder({ item }),
                    control: Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      onClick: ScopedConnectorsSectionMessage.ClickedEnterFolder({ item }),
                      children: "Open"
                    })
                  })
                )
              })
            )
            : SettingsNote(h, {
              text: props.browsing ? "Loading folders…" : "No folders found."
            }),
          Input(h, {
            value: model.folderName,
            placeholder: "Folder name",
            size: "sm",
            ariaLabel: "Folder name",
            attrs: { "data-testid": "mount-folder-name-input" },
            onInput: (value) => ScopedConnectorsSectionMessage.UpdatedFolderName({ value })
          }),
          SettingsAdvanced(h, {
            id: mountFold,
            openIds: model.advancedOpen,
            onToggle: onToggleAdvanced,
            children: [
              Input(h, {
                value: model.folderId,
                placeholder: "Folder ID",
                size: "sm",
                ariaLabel: "Folder ID",
                attrs: { "data-testid": "mount-folder-id-input" },
                onInput: (value) => ScopedConnectorsSectionMessage.UpdatedFolderId({ value })
              }),
              Input(h, {
                value: model.alias,
                placeholder: "Alias, like team-docs",
                size: "sm",
                ariaLabel: "Alias",
                attrs: { "data-testid": "mount-alias-input" },
                onInput: (value) => ScopedConnectorsSectionMessage.UpdatedAlias({ value })
              }),
              props.scope !== "account"
                ? SegmentedControl(h, {
                  key: `mount-visibility-${props.scope}-${props.scopeId}`,
                  value: model.visibility,
                  size: "sm",
                  ariaLabel: "Mount visibility",
                  options: [
                    { value: "team", label: "Team" },
                    { value: "private", label: "Private" },
                    { value: "public", label: "Public" }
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
                    ? [{ value: "read_only", label: "Read only" }]
                    : [
                      { value: "read_write", label: "Read and write" },
                      { value: "approval_gated_write", label: "Ask to write" },
                      { value: "read_only", label: "Read only" }
                    ],
                onChange: (value) => ScopedConnectorsSectionMessage.PickedAccessMode({ value })
              }),
              SegmentedControl(h, {
                key: `mount-sync-mode-${props.scope}-${props.scopeId}`,
                value: model.syncMode,
                size: "sm",
                ariaLabel: "Mount sync mode",
                options: [
                  { value: "bidirectional", label: "Two-way" },
                  { value: "pull_only", label: "Pull" },
                  { value: "mcp_only", label: "Live only" }
                ],
                onChange: (value) => ScopedConnectorsSectionMessage.PickedSyncMode({ value })
              })
            ]
          }),
          h.div.class("flex justify-end gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              onClick: ScopedConnectorsSectionMessage.ClickedCloseMountForm(),
              children: "Cancel"
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "submit-mount-folder-btn" },
              onClick: ScopedConnectorsSectionMessage.SubmittedMountForm(),
              children: "Add folder"
            })
          )
        )
      : null

    return SettingsSection(h, {
      title: "Google Drive",
      testId: `scoped-connectors-section-${props.scope}`,
      attrs: { "data-scope": props.scope, "data-scope-id": props.scopeId },
      rows: [
        ...connectionRows,
        ...inheritedRows,
        ...directRows
      ],
      after: [
        effectiveError
          ? SettingsNote(h, {
            text: effectiveError,
            tone: "alert",
            testId: "scoped-connectors-error"
          })
          : null,
        props.notice
          ? SettingsNote(h, { text: props.notice, testId: "scoped-connectors-notice" })
          : null,
        activeConnections.length > 0 && inheritedRows.length === 0 && directRows.length === 0 &&
          !model.mountFormOpen
          ? SettingsNote(h, { text: "No folders yet." })
          : null,
        mountForm,
        model.editingAllowlistMountId
          ? h.div
            .attrs({ "data-testid": "scoped-mount-allowlist-editor" })
            .class("oa-settings-fields")
            .children(
              SettingsNote(h, {
                text: "Member allowed tools (comma-separated patterns, e.g. sales_*, read_*, !delete_*). Owners and admins keep full access."
              }),
              Input(h, {
                value: model.allowlistMemberDraft,
                placeholder: "e.g. sales_*, lookup_account, !delete_*",
                size: "sm",
                ariaLabel: "Member allowed MCP tools",
                attrs: { "data-testid": "scoped-mount-allowlist-input" },
                onInput: (value) => ScopedConnectorsSectionMessage.UpdatedAllowlistDraft({ value })
              }),
              h.div.class("flex justify-end gap-2").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  onClick: ScopedConnectorsSectionMessage.ClickedCancelAllowlist(),
                  children: "Cancel"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: { "data-testid": "scoped-mount-allowlist-save-btn" },
                  onClick: ScopedConnectorsSectionMessage.SubmittedAllowlist(),
                  children: "Save allowlist"
                })
              )
            )
          : null,
        SettingsAdvanced(h, {
          id: sectionFold,
          openIds: model.advancedOpen,
          onToggle: onToggleAdvanced,
          rows: [
            ...activeConnections.map((conn) =>
              SettingsRow(h, {
                key: `conn-adv-${conn.connectionId}`,
                pair: { primary: conn.accountLabel, muted: conn.provider.replace(/_/g, " ") },
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": `scoped-connection-revoke-${conn.connectionId}` },
                  onClick: ScopedConnectorsSectionMessage.ClickedRevokeConnection({
                    connectionId: conn.connectionId
                  }),
                  children: "Disconnect"
                })
              })
            ),
            activeConnections.length > 0
              ? SettingsRow(h, {
                key: "conn-adv-add",
                label: "Another account",
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": `connect-gdrive-btn-${props.scope}` },
                  onClick: ScopedConnectorsSectionMessage.ClickedConnectProvider({
                    provider: "google_drive"
                  }),
                  children: "Connect"
                })
              })
              : null,
            SettingsRow(h, {
              key: "conn-adv-refresh",
              label: "Folders and accounts",
              control: Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: props.loading,
                attrs: { "data-testid": `scoped-connectors-refresh-${props.scope}` },
                onClick: ScopedConnectorsSectionMessage.ClickedRefresh(),
                children: "Refresh"
              })
            })
          ]
        })
      ]
    })
  }
})
