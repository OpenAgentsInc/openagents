import { Effect } from "effect"
import type {
  BrowsableResourceItem,
  ConnectorMountRecord,
  OAuthConnectionPublicRecord
} from "@openagentsinc/shared/scoped-connectors.ts"
import { control, defineStories } from "../library/story.ts"
import { ScopedConnectorsSection } from "./ScopedConnectorsSection.ts"

const connection: OAuthConnectionPublicRecord = {
  connectionId: "conn_1",
  ownerScope: "account",
  ownerId: "acct_1",
  createdByAccountId: "acct_1",
  provider: "google_drive",
  authKind: "oauth2_pkce",
  displayName: "Google Drive",
  accountLabel: "ada@example.com",
  grantedScopes: ["drive"],
  status: "connected",
  connectedMs: 1_700_000_000_000,
  expiresAtMs: null
}

const mount = (
  id: string,
  name: string,
  extra: Partial<ConnectorMountRecord> = {}
): ConnectorMountRecord => ({
  mountId: id,
  targetScope: "team",
  targetId: "team_1",
  connectionId: "conn_1",
  provider: "google_drive",
  alias: id,
  displayName: name,
  visibility: "team",
  accessMode: "read_write",
  enabled: true,
  liveToolsMounted: true,
  resourceFilter: {
    kind: "google_drive",
    rootFolderId: `folder_${id}`,
    rootFolderName: name,
    includeSubfolders: true,
    syncMode: "bidirectional"
  },
  syncedFileCount: 42,
  createdByAccountId: "acct_1",
  createdMs: 1_700_000_000_000,
  updatedMs: 1_700_000_000_000,
  ...extra
})

const inherited = [
  mount("mnt_specs", "Product specs", {
    inheritedFromTeamId: "team_1",
    inheritedFromTeamName: "Design"
  }),
  mount("mnt_old", "Archive", {
    inheritedFromTeamId: "team_1",
    inheritedFromTeamName: "Design",
    overriddenDisabled: true
  })
]

const direct = [
  mount("mnt_docs", "Team docs"),
  mount("mnt_assets", "Assets", { accessMode: "read_only", syncStatus: "error" })
]

const browsed: ReadonlyArray<BrowsableResourceItem> = [
  { id: "f1", name: "Roadmap", kind: "folder", hasChildren: true },
  { id: "f2", name: "Shared drive", kind: "drive", hasChildren: true }
]

export default defineStories({
  group: "Screens",
  title: "ScopedConnectorsSection",
  spec: "COMPONENT-LIBRARY.md#428-settingssection",
  status: "draft",
  tokens: ["--oa-hairline-subtle", "--oa-ink-primary", "--oa-ink-muted", "--oa-sem-ok"],
  args: {
    scope: control.select(["team", "project", "account"], "team"),
    state: control.select(["off", "login", "connected", "folders"], "folders")
  },
  render: (h, args, ctx) => {
    const connected = args.state === "connected" || args.state === "folders"
    const folders = args.state === "folders"
    return h.div.style({ width: "100%", maxWidth: "640px" }).children(
      ScopedConnectorsSection(h, {
        key: ctx.key,
        props: {
          scope: args.scope,
          scopeId: `${args.scope}_1`,
          scopeLabel: "Design",
          connections: connected
            ? [connection]
            : args.state === "login"
              ? [{ ...connection, status: "expired" }]
              : [],
          mounts: folders ? direct : [],
          inheritedTeamMounts: folders && args.scope === "project" ? inherited : [],
          browsedItems: browsed,
          browsingConnectionId: null,
          loading: false,
          browsing: false,
          busyId: null,
          error: null,
          notice: null
        },
        onEmit: {
          RequestedStartOAuth: () => ctx.action("Connect", "google_drive"),
          RequestedRevokeConnection: ({ connectionId }) => ctx.action("Disconnect", connectionId),
          RequestedBrowseResources: ({ connectionId }) => ctx.action("Browse", connectionId),
          RequestedMountFolder: ({ alias }) => ctx.action("Add folder", alias),
          RequestedSyncMount: ({ mountId }) => ctx.action("Sync", mountId),
          RequestedUnmount: ({ mountId }) => ctx.action("Remove", mountId),
          RequestedToggleProjectOverride: ({ teamMountId }) => ctx.action("Use", teamMountId),
          RequestedUpdateMountAllowlist: ({ mountId }) => ctx.action("Allowlist", mountId),
          RequestedRefresh: () => ctx.action("Refresh", "")
        }
      })
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.expect(Locator.text("Team docs")).toExist()
          yield* play.expect(Locator.text("Add folder")).toExist()
        })
    },
    Off: { args: { state: "off" } },
    NeedsLogin: { args: { state: "login" } },
    Connected: { args: { state: "connected" } },
    Project: { args: { scope: "project" } },
    Matrix: { matrix: { scope: "*", state: "*" } }
  },
  // Title, the account row, four folder rows with their values, the closed
  // menus of those rows (the test counts their items) and Advanced.
  budget: { words: 30 }
})
