import type { MeshApiKeySummary } from "@openagentsinc/shared/mesh.ts"
import { ConsoleApiKeysPanel, type ConsoleApiKeyStatusFilter } from "./ConsoleApiKeysPanel.ts"
import { control, defineStories } from "./library/story.ts"

const SAMPLE_KEYS: ReadonlyArray<MeshApiKeySummary> = [
  {
    keyId: "key_prod_1",
    accountId: "wos_demo",
    label: "Production Agent",
    prefix: "oa_live_2546",
    scopes: ["mesh:inference"],
    minTier: "tee",
    promptCacheMode: "on",
    teamId: "team_oa",
    workspaceName: "OpenAgents",
    createdByName: "Christopher David",
    expiresAtMs: null,
    createdAtMs: Date.UTC(2026, 9, 10),
    lastUsedAtMs: Date.UTC(2026, 11, 12),
    revokedAtMs: null
  },
  {
    keyId: "key_ci_2",
    accountId: "wos_demo",
    label: "CI Runner",
    prefix: "oa_live_8c19",
    scopes: ["mesh:inference"],
    minTier: "auto",
    promptCacheMode: "on",
    teamId: null,
    workspaceName: "Personal",
    createdByName: "Christopher David",
    expiresAtMs: Date.UTC(2027, 2, 10),
    createdAtMs: Date.UTC(2026, 8, 28),
    lastUsedAtMs: null,
    revokedAtMs: null
  },
  {
    keyId: "key_old_3",
    accountId: "wos_demo",
    label: "Legacy Staging",
    prefix: "oa_live_110a",
    scopes: ["mesh:inference"],
    minTier: "auto",
    promptCacheMode: "off",
    teamId: "team_oa",
    workspaceName: "OpenAgents",
    createdByName: "Christopher David",
    expiresAtMs: null,
    createdAtMs: Date.UTC(2026, 7, 16),
    lastUsedAtMs: null,
    revokedAtMs: Date.UTC(2026, 9, 1)
  }
]

export default defineStories({
  group: "Patterns",
  title: "ConsoleApiKeysPanel",
  covers: ["ConsoleApiKeysPanel"],
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert"
  ],
  layout: "fill",
  args: {
    statusFilter: control.select(["active", "revoked", "all"], "active"),
    createModalOpen: control.boolean(false),
    createAdvancedOpen: control.boolean(false),
    showMinted: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      ConsoleApiKeysPanel(h, {
        baseUrl: "https://openagents.com/api/v1",
        keys: SAMPLE_KEYS,
        workspaces: [{ id: "team_oa", name: "OpenAgents" }],
        searchQuery: "",
        workspaceFilter: "all",
        statusFilter: args.statusFilter as ConsoleApiKeyStatusFilter,
        createModalOpen: args.createModalOpen,
        newKeyName: "Production key",
        newKeyExpiry: "never",
        newKeyWorkspaceId: "team_oa",
        newKeyMinTier: "auto",
        newKeyCacheMode: "on",
        createAdvancedOpen: args.createAdvancedOpen,
        newlyMintedKey: args.showMinted
          ? { label: "Production key", secret: "oa_live_sample_secret_do_not_use_in_prod" }
          : null,
        onChangeSearch: (q) => ctx.action("Search", q),
        onChangeWorkspaceFilter: (w) => ctx.action("WorkspaceFilter", w),
        onChangeStatusFilter: (st) => ctx.set("statusFilter", st),
        onOpenCreateModal: ctx.set("createModalOpen", true),
        onCloseCreateModal: ctx.set("createModalOpen", false),
        onChangeNewKeyName: (v) => ctx.action("KeyName", v),
        onChangeNewKeyExpiry: (p) => ctx.action("Expiry", p),
        onToggleCreateAdvanced: (open) => ctx.set("createAdvancedOpen", open),
        onSubmitCreateKey: ctx.set("showMinted", true),
        onDismissMintedKey: ctx.set("showMinted", false),
        onRotateKey: (id) => ctx.action("Rotate", id),
        onRevokeKey: (id) => ctx.action("Revoke", id)
      })
    ),
  stories: {
    ActiveKeys: {
      args: { statusFilter: "active", createModalOpen: false, showMinted: false },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("apikey-row-key_prod_1")).toExist()
    },
    CreateModal: {
      args: { statusFilter: "active", createModalOpen: true, createAdvancedOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("apikeys-create-modal")).toExist()
    },
    MintedSecret: {
      args: { statusFilter: "active", createModalOpen: false, showMinted: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("apikeys-minted-secret")).toExist()
    }
  },
  budget: { words: 0 }
})
