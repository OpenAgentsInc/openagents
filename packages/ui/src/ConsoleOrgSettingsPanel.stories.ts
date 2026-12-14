import {
  ConsoleMembersPanel,
  ConsoleOrgOverviewPanel,
  ConsolePrivacyPanel,
  ConsoleRateLimitsPanel,
  ConsoleWorkspacesPanel
} from "./ConsoleOrgSettingsPanel.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Patterns",
  title: "ConsoleOrgOverviewPanel",
  covers: [
    "ConsoleOrgOverviewPanel",
    "ConsoleMembersPanel",
    "ConsoleWorkspacesPanel",
    "ConsoleRateLimitsPanel",
    "ConsolePrivacyPanel"
  ],
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn"
  ],
  layout: "fill",
  args: {
    panel: control.select(["overview", "members", "workspaces", "rate-limits", "privacy"], "overview"),
    zdrPreferred: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const content =
      args.panel === "members"
        ? ConsoleMembersPanel(h, {
            workspaceName: "OpenAgents",
            isTeamWorkspace: true,
            canManage: true,
            members: [
              {
                accountId: "wos_1",
                displayName: "Christopher David",
                email: "chris@openagents.com",
                role: "owner",
                isSelf: true
              },
              {
                accountId: "wos_2",
                displayName: "Alex Rivera",
                email: "alex@openagents.com",
                role: "admin"
              }
            ],
            invitations: [{ id: "inv_1", email: "sam@openagents.com", role: "member" }],
            inviteEmailDraft: "",
            inviteRoleDraft: "member",
            onChangeInviteEmail: (v) => ctx.action("InviteEmail", v),
            onChangeInviteRole: (r) => ctx.action("InviteRole", r),
            onSubmitInvite: ctx.action("Invite", "send"),
            onUpdateRole: (id, role) => ctx.action(`Role:${id}`, role),
            onRemoveMember: (id) => ctx.action("Remove", id),
            onRevokeInvitation: (id) => ctx.action("RevokeInvite", id)
          })
        : args.panel === "workspaces"
          ? ConsoleWorkspacesPanel(h, {
              workspaces: [
                { id: null, name: "Personal", planLabel: "Pro", memberCount: 1, active: false },
                { id: "team_oa", name: "OpenAgents", planLabel: "Pro", memberCount: 4, active: true }
              ],
              newWorkspaceName: "",
              onChangeNewWorkspaceName: (v) => ctx.action("NewWorkspace", v),
              onSubmitCreateWorkspace: ctx.action("CreateWorkspace", "submit"),
              onSelectWorkspace: (id) => ctx.action("SwitchWorkspace", id ?? "personal")
            })
          : args.panel === "rate-limits"
            ? ConsoleRateLimitsPanel(h, {
                rateLimits: {
                  plan: "pro",
                  planLabel: "Pro",
                  billingModelLabel: "Pay as you go",
                  requestsPerMinute: 300,
                  inputTokensPerMinute: 1_000_000,
                  outputTokensPerMinute: 250_000,
                  concurrentSandboxes: 10,
                  monthlyBudgetUsdMicros: 250_000_000,
                  monthSpendUsdMicros: 112_500_000,
                  alert75Reached: false,
                  alert95Reached: false
                },
                budgetDraftUsd: "250",
                onChangeBudgetDraft: (v) => ctx.action("BudgetDraft", v),
                onSaveBudget: ctx.action("SaveBudget", "250"),
                onClearBudget: ctx.action("ClearBudget", "null")
              })
            : args.panel === "privacy"
              ? ConsolePrivacyPanel(h, {
                  zdrPreferred: args.zdrPreferred,
                  encryptionTier: "pro_tee",
                  offlineSyncPreference: "selective",
                  promptCacheMode: "on",
                  onToggleZdr: (enabled) => ctx.set("zdrPreferred", enabled),
                  onChangeEncryptionTier: (t) => ctx.action("Encryption", t),
                  onChangeOfflineSync: (p) => ctx.action("Sync", p),
                  onChangePromptCache: (m) => ctx.action("Cache", m)
                })
              : ConsoleOrgOverviewPanel(h, {
                  workspaceName: "OpenAgents",
                  workspaceId: "team_oa_138b46",
                  isTeamWorkspace: true,
                  canRenameWorkspace: true,
                  canLeaveWorkspace: true,
                  planLabel: "Pro",
                  billingModelLabel: "Pay as you go",
                  billingEmail: "chris@openagents.com",
                  billingAddress: null,
                  displayName: "Christopher David",
                  email: "chris@openagents.com",
                  accountId: "wos_01k8abc",
                  timeZonePref: "auto",
                  activeTimeZone: "America/New_York",
                  openAdvancedIds: [],
                  onToggleRenameWorkspace: (open) => ctx.action("Rename", String(open)),
                  onChangeTimeZone: (tz) => ctx.action("TimeZone", tz),
                  onLeaveWorkspace: ctx.action("Leave", "team_oa"),
                  onLogOut: ctx.action("LogOut", "click")
                })

    return h.div.attrs({ "data-words": "skip" }).children(content)
  },
  stories: {
    Overview: {
      args: { panel: "overview" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("org-workspace-name")).toHaveText("OpenAgents")
    },
    Members: {
      args: { panel: "members" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("members-invite-card")).toExist()
    },
    Workspaces: {
      args: { panel: "workspaces" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("console-workspaces-panel")).toExist()
    },
    RateLimits: {
      args: { panel: "rate-limits" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("rate-limits-spend-cap-card")).toExist()
    },
    Privacy: {
      args: { panel: "privacy", zdrPreferred: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("privacy-zdr-switch")).toExist()
    }
  },
  budget: { words: 0 }
})
