import {
  formatBillingHistoryCsv,
  formatUsageSeriesCsv,
  resolveRateLimitsForPlan,
  type BillingAddress
} from "@openagentsinc/shared/billing.ts"
import {
  ConsoleApiKeysPanel,
  ConsoleBillingPanel,
  ConsoleMembersPanel,
  ConsoleOrgOverviewPanel,
  ConsolePrivacyPanel,
  ConsoleRateLimitsPanel,
  ConsoleUsagePanel,
  ConsoleWorkspacesPanel,
  selectUsageSeriesForPeriod
} from "@openagentsinc/ui"
import { Stream } from "effect"
import { Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  AcceptInvitationCmd,
  buildBillingAddressDraft,
  CreateApiKeyCmd,
  CreateCreditsCheckoutCmd,
  CreateWorkspaceCmd,
  InviteMemberCmd,
  LoadApiKeysCmd,
  LoadBillingConsoleCmd,
  LoadTeamConsoleCmd,
  LoadUsageExtrasCmd,
  OpenBillingPortalCmd,
  PatchBillingProfileCmd,
  RedeemCreditCodeCmd,
  RemoveMemberCmd,
  RenameWorkspaceCmd,
  RevokeApiKeyCmd,
  RevokeInvitationCmd,
  RotateApiKeyCmd,
  SettingsConsoleEmit,
  SettingsConsoleMessage,
  SettingsConsoleModel,
  SettingsConsolePanelProps,
  triggerClientCsvDownload,
  UpdateAutoRechargeCmd,
  UpdateMemberRoleCmd
} from "../commands/settingsConsoleCommands.ts"

export { SettingsConsoleEmit, SettingsConsolePanelProps }

const readTopUpNoticeFromWindow = (): string | null => {
  if (typeof window === "undefined") return null
  try {
    const params = new URLSearchParams(window.location.search)
    const status = params.get("topup")
    if (status === "success") return "Credits added."
    if (status === "cancelled") return "Cancelled."
    return null
  } catch (err) {
    void err
    return null
  }
}

const resolveApiBaseUrl = (): string => {
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/api/v1`
  }
  return "https://openagents.com/api/v1"
}

export const SettingsConsolePanel = Html.component({
  name: "SettingsConsolePanel",
  props: SettingsConsolePanelProps,
  model: SettingsConsoleModel,
  message: SettingsConsoleMessage,
  events: SettingsConsoleEmit,
  restore: false
}).make({
  init: ({ props }) => ({
    loadedKey: null,
    refreshTick: 0,
    loading: false,
    notice: props.section === "billing" ? readTopUpNoticeFromWindow() : null,
    error: null,

    profile: null,
    history: [],
    selectedHistoryId: null,

    addFundsOpen: false,
    selectedTopUpUsd: 25,
    customTopUpDraft: "",
    checkoutBusy: false,

    redeemOpen: false,
    redeemCodeDraft: "",
    redeemBusy: false,

    autoRechargeOpen: false,
    autoRechargeThresholdDraft: "10",
    autoRechargeAmountDraft: "25",
    autoRechargeBusy: false,

    editingEmail: false,
    emailDraft: props.email,
    savingEmail: false,

    editingAddress: false,
    addressLine1Draft: "",
    addressLine2Draft: "",
    addressCityDraft: "",
    addressStateDraft: "",
    addressPostalDraft: "",
    addressCountryDraft: "",
    savingAddress: false,
    portalBusy: false,

    apiKeys: [],
    keySearch: "",
    keyWorkspaceFilter: "all",
    keyStatusFilter: "active" as const,
    createModalOpen: false,
    createAdvancedOpen: false,
    newKeyName: "",
    newKeyExpiry: "never" as const,
    newKeyWorkspaceId: props.activeTeamId ?? "personal",
    newKeyMinTier: "auto" as const,
    newKeyCacheMode: "on" as const,
    creatingKey: false,
    rotatingKeyId: null,
    revokingKeyId: null,
    newlyMintedKey: null,

    usagePeriod: "30d" as const,
    usageGranularity: "daily" as const,
    usageTraffic: "all" as const,
    usageBreakdownMetric: "inputTokens" as const,
    selectedBucketMs: null,
    fetchedByModel: [],
    savedUsdMicros: 0,

    renamingWorkspace: false,
    workspaceNameDraft: "",
    savingWorkspaceName: false,
    members: [],
    invitations: [],
    pendingWorkspaceInvitations: [],
    acceptingInviteId: null,
    inviteEmailDraft: "",
    inviteRoleDraft: "member" as const,
    invitingMember: false,
    newWorkspaceName: "",
    creatingWorkspace: false,
    fetchedTeams: [],
    budgetDraftUsd: "",
    savingBudget: false,
    savingPrivacy: false
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") return []
    const desiredKey = `${props.section}:${props.activeTeamId ?? "personal"}:${props.activeTimeZone}:${model.refreshTick}`
    if (model.loadedKey === desiredKey) return []
    return [
      Subscription.make(
        `settings/console-load/${desiredKey}`,
        Stream.make(SettingsConsoleMessage.RequestedLoad({ key: desiredKey }))
      )
    ]
  },
  update: {
    Noop: ($) => $.model,

    RequestedLoad: ($, { key }) => {
      const section = $.props.section
      const teamId = $.props.activeTeamId
      if (section === "api-keys") {
        return $.evolve({ loadedKey: key, loading: true, error: null }).run(
          LoadApiKeysCmd.make({ key })
        )
      }
      if (section === "usage") {
        return $.evolve({ loadedKey: key, loading: true }).run(
          LoadUsageExtrasCmd.make({ key, teamId, timeZone: $.props.activeTimeZone })
        )
      }
      if (section === "members" || section === "workspaces") {
        return $.evolve({ loadedKey: key, loading: true, error: null }).run(
          LoadTeamConsoleCmd.make({ key, teamId })
        )
      }
      return $.evolve({ loadedKey: key, loading: true, error: null }).run(
        LoadBillingConsoleCmd.make({
          key,
          teamId,
          includeHistory: section === "billing"
        })
      )
    },

    SettledBillingLoad: ($, { profile, history, error }) => {
      const addr = buildBillingAddressDraft(profile?.billingAddress)
      const capUsd =
        profile?.monthlyBudgetUsdMicros !== null && profile?.monthlyBudgetUsdMicros !== undefined
          ? String(Math.round(profile.monthlyBudgetUsdMicros / 1_000_000))
          : ""
      return $.evolve({
        loading: false,
        profile: profile ?? $.model.profile,
        history: history.length > 0 || $.props.section === "billing" ? [...history] : $.model.history,
        error,
        emailDraft: profile?.billingEmail ?? profile?.email ?? $.model.emailDraft,
        addressLine1Draft: addr.line1,
        addressLine2Draft: addr.line2,
        addressCityDraft: addr.city,
        addressStateDraft: addr.state,
        addressPostalDraft: addr.postalCode,
        addressCountryDraft: addr.country,
        autoRechargeThresholdDraft:
          profile !== null ? String(profile.autoRecharge.thresholdUsd) : $.model.autoRechargeThresholdDraft,
        autoRechargeAmountDraft:
          profile !== null
            ? String(profile.autoRecharge.rechargeAmountUsd)
            : $.model.autoRechargeAmountDraft,
        budgetDraftUsd: capUsd
      })
    },

    SettledApiKeysLoad: ($, { keys, error }) =>
      $.evolve({ loading: false, apiKeys: [...keys], error }),

    SettledUsageExtrasLoad: ($, { byModel, savedUsdMicros }) =>
      $.evolve({ loading: false, fetchedByModel: [...byModel], savedUsdMicros }),

    SettledTeamLoad: ($, { members, invitations, pendingWorkspaceInvitations, teams, error }) =>
      $.evolve({
        loading: false,
        members: [...members],
        invitations: [...invitations],
        pendingWorkspaceInvitations: [...pendingWorkspaceInvitations],
        fetchedTeams: [...teams],
        error
      }),

    SettledProfilePatch: ($, { profile, notice, error }) =>
      $.evolve({
        profile: profile ?? $.model.profile,
        savingEmail: false,
        savingAddress: false,
        savingBudget: false,
        savingPrivacy: false,
        editingEmail: error ? $.model.editingEmail : false,
        editingAddress: error ? $.model.editingAddress : false,
        notice,
        error
      }),

    SettledCheckout: ($, { error }) => $.evolve({ checkoutBusy: false, error }),
    SettledPortal: ($, { error }) => $.evolve({ portalBusy: false, error }),

    SettledRedeem: ($, { ok, notice, error }) => {
      const next = $.evolve({
        redeemBusy: false,
        redeemOpen: ok ? false : $.model.redeemOpen,
        redeemCodeDraft: ok ? "" : $.model.redeemCodeDraft,
        notice,
        error,
        refreshTick: ok ? $.model.refreshTick + 1 : $.model.refreshTick
      })
      return ok ? next.emit(SettingsConsoleEmit.RequestedRefreshBalance()) : next
    },

    SettledAutoRecharge: ($, { ok, enabled, thresholdUsd, rechargeAmountUsd, error }) =>
      $.evolve({
        autoRechargeBusy: false,
        autoRechargeOpen: ok ? false : $.model.autoRechargeOpen,
        error,
        notice: ok ? "Saved." : null,
        profile:
          $.model.profile !== null
            ? {
                ...$.model.profile,
                autoRecharge: {
                  ...$.model.profile.autoRecharge,
                  enabled,
                  thresholdUsd,
                  rechargeAmountUsd,
                  updatedAtMs: Date.now()
                }
              }
            : null
      }),

    SettledCreateKey: ($, { ok, key, secret, error }) =>
      $.evolve({
        creatingKey: false,
        rotatingKeyId: null,
        createModalOpen: ok ? false : $.model.createModalOpen,
        newKeyName: ok ? "" : $.model.newKeyName,
        newlyMintedKey:
          ok && key !== null && secret !== null ? { label: key.label, secret } : $.model.newlyMintedKey,
        notice: ok ? "Key created." : null,
        error,
        refreshTick: ok ? $.model.refreshTick + 1 : $.model.refreshTick
      }),

    SettledKeyMutation: ($, { notice, error }) =>
      $.evolve({
        revokingKeyId: null,
        rotatingKeyId: null,
        notice,
        error,
        refreshTick: error === null ? $.model.refreshTick + 1 : $.model.refreshTick
      }),

    SettledWorkspaceCreated: ($, { teamId, notice, error }) => {
      const next = $.evolve({
        creatingWorkspace: false,
        acceptingInviteId: null,
        newWorkspaceName: error === null ? "" : $.model.newWorkspaceName,
        notice,
        error,
        refreshTick: error === null ? $.model.refreshTick + 1 : $.model.refreshTick
      })
      return teamId !== null ? next.emit(SettingsConsoleEmit.SelectedTeam({ teamId })) : next
    },

    SettledOrgMutation: ($, { notice, error, switchedToPersonal }) => {
      const next = $.evolve({
        savingWorkspaceName: false,
        renamingWorkspace: error === null ? false : $.model.renamingWorkspace,
        invitingMember: false,
        inviteEmailDraft: error === null ? "" : $.model.inviteEmailDraft,
        notice,
        error,
        refreshTick: error === null ? $.model.refreshTick + 1 : $.model.refreshTick
      })
      return switchedToPersonal === true
        ? next.emit(SettingsConsoleEmit.SelectedTeam({ teamId: null }))
        : next
    },

    // Billing handlers
    ToggledAddFunds: ($, { open }) => $.evolve({ addFundsOpen: open, redeemOpen: false, error: null }),
    SelectedTopUpUsd: ($, { amountUsd }) =>
      $.evolve({ selectedTopUpUsd: amountUsd, customTopUpDraft: "" }),
    ChangedCustomTopUp: ($, { value }) => $.evolve({ customTopUpDraft: value }),
    SubmittedTopUp: ($) => {
      const custom = $.model.customTopUpDraft.trim()
      const parsed = custom.length > 0 ? Math.trunc(Number(custom)) : $.model.selectedTopUpUsd
      const amountUsd = Number.isFinite(parsed) && parsed >= 5 && parsed <= 1000 ? parsed : $.model.selectedTopUpUsd
      return $.evolve({ checkoutBusy: true, error: null, notice: null }).run(
        CreateCreditsCheckoutCmd.make({ amountUsd, teamId: $.props.activeTeamId })
      )
    },

    ToggledRedeem: ($, { open }) => $.evolve({ redeemOpen: open, addFundsOpen: false, error: null }),
    ChangedRedeemCode: ($, { value }) => $.evolve({ redeemCodeDraft: value }),
    SubmittedRedeem: ($) => {
      const code = $.model.redeemCodeDraft.trim()
      if (code.length === 0) return $.model
      return $.evolve({ redeemBusy: true, error: null, notice: null }).run(
        RedeemCreditCodeCmd.make({ code, teamId: $.props.activeTeamId })
      )
    },

    ToggledAutoRecharge: ($, { enabled }) => {
      const threshold = Math.max(1, Number($.model.autoRechargeThresholdDraft) || 10)
      const amount = Math.max(5, Number($.model.autoRechargeAmountDraft) || 25)
      return $.evolve({ autoRechargeBusy: true, error: null }).run(
        UpdateAutoRechargeCmd.make({ enabled, thresholdUsd: threshold, rechargeAmountUsd: amount })
      )
    },
    ToggledAutoRechargeConfig: ($, { open }) => $.evolve({ autoRechargeOpen: open }),
    ChangedAutoRechargeThreshold: ($, { value }) => $.evolve({ autoRechargeThresholdDraft: value }),
    ChangedAutoRechargeAmount: ($, { value }) => $.evolve({ autoRechargeAmountDraft: value }),
    SavedAutoRecharge: ($) => {
      const threshold = Math.max(1, Number($.model.autoRechargeThresholdDraft) || 10)
      const amount = Math.max(5, Number($.model.autoRechargeAmountDraft) || 25)
      const enabled = $.model.profile?.autoRecharge.enabled ?? true
      return $.evolve({ autoRechargeBusy: true, error: null }).run(
        UpdateAutoRechargeCmd.make({ enabled, thresholdUsd: threshold, rechargeAmountUsd: amount })
      )
    },

    ClickedManagePayment: ($) =>
      $.evolve({ portalBusy: true, error: null }).run(
        OpenBillingPortalCmd.make({ teamId: $.props.activeTeamId })
      ),

    ToggledEditEmail: ($, { open }) =>
      $.evolve({
        editingEmail: open,
        emailDraft: $.model.profile?.billingEmail ?? $.props.email
      }),
    ChangedEmailDraft: ($, { value }) => $.evolve({ emailDraft: value }),
    SavedEmail: ($) => {
      const email = $.model.emailDraft.trim()
      return $.evolve({ savingEmail: true, error: null, notice: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ billingEmail: email.length > 0 ? email : null }),
          successNotice: "Email saved."
        })
      )
    },

    ToggledEditAddress: ($, { open }) => $.evolve({ editingAddress: open }),
    ChangedAddressField: ($, { field, value }) => {
      if (field === "line1") return $.evolve({ addressLine1Draft: value })
      if (field === "line2") return $.evolve({ addressLine2Draft: value })
      if (field === "city") return $.evolve({ addressCityDraft: value })
      if (field === "state") return $.evolve({ addressStateDraft: value })
      if (field === "postalCode") return $.evolve({ addressPostalDraft: value })
      return $.evolve({ addressCountryDraft: value })
    },
    SavedAddress: ($) => {
      const line1 = $.model.addressLine1Draft.trim()
      const billingAddress: BillingAddress | null =
        line1.length > 0
          ? {
              line1,
              ...($.model.addressLine2Draft.trim()
                ? { line2: $.model.addressLine2Draft.trim() }
                : {}),
              city: $.model.addressCityDraft.trim(),
              ...($.model.addressStateDraft.trim()
                ? { state: $.model.addressStateDraft.trim() }
                : {}),
              postalCode: $.model.addressPostalDraft.trim(),
              country: $.model.addressCountryDraft.trim() || "US"
            }
          : null
      return $.evolve({ savingAddress: true, error: null, notice: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ billingAddress }),
          successNotice: "Address saved."
        })
      )
    },

    ExportedBillingCsv: ($) => {
      triggerClientCsvDownload("openagents-billing-history.csv", formatBillingHistoryCsv($.model.history))
      return $.model
    },
    SelectedHistoryRow: ($, { id }) => $.evolve({ selectedHistoryId: id }),

    // API keys handlers
    ChangedKeySearch: ($, { query }) => $.evolve({ keySearch: query }),
    ChangedKeyWorkspaceFilter: ($, { workspaceId }) => $.evolve({ keyWorkspaceFilter: workspaceId }),
    ChangedKeyStatusFilter: ($, { status }) => $.evolve({ keyStatusFilter: status }),
    OpenedCreateKeyModal: ($) =>
      $.evolve({
        createModalOpen: true,
        newKeyWorkspaceId: $.props.activeTeamId ?? "personal",
        error: null
      }),
    ClosedCreateKeyModal: ($) => $.evolve({ createModalOpen: false, createAdvancedOpen: false }),
    ChangedNewKeyName: ($, { value }) => $.evolve({ newKeyName: value }),
    ChangedNewKeyExpiry: ($, { preset }) => $.evolve({ newKeyExpiry: preset }),
    ChangedNewKeyWorkspace: ($, { workspaceId }) => $.evolve({ newKeyWorkspaceId: workspaceId }),
    ChangedNewKeyMinTier: ($, { tier }) => $.evolve({ newKeyMinTier: tier }),
    ChangedNewKeyCacheMode: ($, { mode }) => $.evolve({ newKeyCacheMode: mode }),
    ToggledCreateAdvanced: ($, { open }) => $.evolve({ createAdvancedOpen: open }),
    SubmittedCreateKey: ($) => {
      const label = $.model.newKeyName.trim()
      if (label.length === 0) return $.model
      const teamId = $.model.newKeyWorkspaceId === "personal" ? null : $.model.newKeyWorkspaceId
      const wsName =
        teamId === null
          ? "Personal"
          : ($.props.teams.find((t) => t.id === teamId)?.name ?? "Workspace")
      return $.evolve({ creatingKey: true, error: null, notice: null }).run(
        CreateApiKeyCmd.make({
          label,
          expiryPreset: $.model.newKeyExpiry,
          teamId,
          workspaceName: wsName,
          minTier: $.model.newKeyMinTier,
          promptCacheMode: $.model.newKeyCacheMode
        })
      )
    },
    DismissedMintedKey: ($) => $.evolve({ newlyMintedKey: null }),
    ClickedRotateKey: ($, { keyId }) => {
      const target = $.model.apiKeys.find((k) => k.keyId === keyId)
      if (!target) return $.model
      return $.evolve({ rotatingKeyId: keyId, error: null, notice: null }).run(
        RotateApiKeyCmd.make({
          oldKeyId: keyId,
          label: target.label,
          teamId: target.teamId ?? null,
          workspaceName: target.workspaceName ?? "Personal",
          minTier: target.minTier,
          promptCacheMode: target.promptCacheMode ?? "on",
          expiresAtMs: target.expiresAtMs ?? null
        })
      )
    },
    ClickedRevokeKey: ($, { keyId }) =>
      $.evolve({ revokingKeyId: keyId, error: null, notice: null }).run(
        RevokeApiKeyCmd.make({ keyId })
      ),

    // Usage handlers
    ChangedUsageTraffic: ($, { traffic }) => $.evolve({ usageTraffic: traffic }),
    ChangedUsagePeriod: ($, { period }) =>
      $.evolve({
        usagePeriod: period,
        usageGranularity: period === "24h" ? "hourly" : "daily",
        selectedBucketMs: null
      }),
    ChangedUsageGranularity: ($, { granularity }) =>
      $.evolve({
        usageGranularity: granularity,
        usagePeriod: granularity === "hourly" ? "24h" : $.model.usagePeriod === "24h" ? "7d" : $.model.usagePeriod,
        selectedBucketMs: null
      }),
    ChangedUsageBreakdownMetric: ($, { metric }) => $.evolve({ usageBreakdownMetric: metric }),
    SelectedUsageBucket: ($, { bucketStartMs }) => $.evolve({ selectedBucketMs: bucketStartMs }),
    ChangedTimeZone: ($, { timeZone }) => $.emit(SettingsConsoleEmit.ChangedTimeZone({ timeZone })),
    ClickedRefreshUsage: ($) =>
      $.evolve({ refreshTick: $.model.refreshTick + 1 }).emit(
        SettingsConsoleEmit.RequestedRefreshBalance()
      ),
    ExportedUsageCsv: ($) => {
      const effectivePeriod =
        $.model.usageGranularity === "hourly"
          ? "24h"
          : $.model.usagePeriod === "24h"
            ? "7d"
            : $.model.usagePeriod
      const buckets = selectUsageSeriesForPeriod(
        $.props.usageHourlySeries,
        $.props.usageDailySeries,
        effectivePeriod
      )
      triggerClientCsvDownload("openagents-usage.csv", formatUsageSeriesCsv(buckets))
      return $.model
    },

    // Org / Members / Workspaces / Rate limits / Privacy handlers
    ToggledRenameWorkspace: ($, { open }) => {
      const currentTeam = $.props.teams.find((t) => t.id === $.props.activeTeamId)
      return $.evolve({
        renamingWorkspace: open,
        workspaceNameDraft: currentTeam?.name ?? ""
      })
    },
    ChangedWorkspaceNameDraft: ($, { value }) => $.evolve({ workspaceNameDraft: value }),
    SavedWorkspaceName: ($) => {
      const teamId = $.props.activeTeamId
      const name = $.model.workspaceNameDraft.trim()
      if (!teamId || name.length === 0) return $.model
      return $.evolve({ savingWorkspaceName: true, error: null, notice: null }).run(
        RenameWorkspaceCmd.make({ teamId, name })
      )
    },
    ClickedGoBillingEmail: ($) => $.emit(SettingsConsoleEmit.RequestedNav({ nav: "billing" })),
    ClickedGoBillingAddress: ($) => $.emit(SettingsConsoleEmit.RequestedNav({ nav: "billing" })),
    ToggledAdvanced: ($, { id, open }) =>
      $.emit(SettingsConsoleEmit.ToggledAdvanced({ id, open })),
    ClickedLeaveWorkspace: ($) => {
      if (!$.props.activeTeamId || !$.props.accountId) return $.model
      return $.run(
        RemoveMemberCmd.make({
          teamId: $.props.activeTeamId,
          memberId: $.props.accountId,
          isSelf: true
        })
      )
    },
    ClickedLogOut: ($) => $.emit(SettingsConsoleEmit.RequestedSignOut()),

    ChangedInviteEmail: ($, { value }) => $.evolve({ inviteEmailDraft: value }),
    ChangedInviteRole: ($, { role }) => $.evolve({ inviteRoleDraft: role }),
    SubmittedInvite: ($) => {
      const teamId = $.props.activeTeamId
      const email = $.model.inviteEmailDraft.trim()
      if (!teamId || email.length === 0) return $.model
      return $.evolve({ invitingMember: true, error: null, notice: null }).run(
        InviteMemberCmd.make({ teamId, email, role: $.model.inviteRoleDraft })
      )
    },
    ChangedMemberRole: ($, { memberId, role }) => {
      if (!$.props.activeTeamId) return $.model
      return $.run(UpdateMemberRoleCmd.make({ teamId: $.props.activeTeamId, memberId, role }))
    },
    ClickedRemoveMember: ($, { memberId }) => {
      if (!$.props.activeTeamId) return $.model
      return $.run(
        RemoveMemberCmd.make({
          teamId: $.props.activeTeamId,
          memberId,
          isSelf: memberId === $.props.accountId
        })
      )
    },
    ClickedRevokeInvitation: ($, { inviteId }) =>
      $.run(RevokeInvitationCmd.make({ inviteId })),

    ChangedNewWorkspaceName: ($, { value }) => $.evolve({ newWorkspaceName: value }),
    SubmittedCreateWorkspace: ($) => {
      const name = $.model.newWorkspaceName.trim()
      if (name.length === 0) return $.model
      return $.evolve({ creatingWorkspace: true, error: null, notice: null }).run(
        CreateWorkspaceCmd.make({ name })
      )
    },
    SelectedWorkspace: ($, { teamId }) => $.emit(SettingsConsoleEmit.SelectedTeam({ teamId })),
    ClickedAcceptInvitation: ($, { inviteId }) =>
      $.evolve({ acceptingInviteId: inviteId, error: null, notice: null }).run(
        AcceptInvitationCmd.make({ inviteId })
      ),

    ChangedBudgetDraft: ($, { value }) => $.evolve({ budgetDraftUsd: value }),
    SavedBudget: ($) => {
      const parsed = Number($.model.budgetDraftUsd.trim())
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return $.evolve({ error: "Invalid USD cap." })
      }
      const micros = Math.round(parsed * 1_000_000)
      return $.evolve({ savingBudget: true, error: null, notice: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ monthlyBudgetUsdMicros: micros }),
          successNotice: "Cap saved."
        })
      )
    },
    ClearedBudget: ($) =>
      $.evolve({ savingBudget: true, budgetDraftUsd: "", error: null, notice: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ monthlyBudgetUsdMicros: null }),
          successNotice: "Cap removed."
        })
      ),

    ToggledZdr: ($, { enabled }) =>
      $.evolve({ savingPrivacy: true, error: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ zdrPreferred: enabled }),
          successNotice: "Saved."
        })
      ),
    ChangedEncryptionTier: ($, { tier }) =>
      $.evolve({ savingPrivacy: true, error: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ encryptionTier: tier }),
          successNotice: "Saved."
        })
      ),
    ChangedOfflineSync: ($, { pref }) =>
      $.evolve({ savingPrivacy: true, error: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ offlineSyncPreference: pref }),
          successNotice: "Saved."
        })
      ),
    ChangedPromptCache: ($, { mode }) =>
      $.evolve({ savingPrivacy: true, error: null }).run(
        PatchBillingProfileCmd.make({
          teamId: $.props.activeTeamId,
          bodyJson: JSON.stringify({ promptCacheMode: mode }),
          successNotice: "Saved."
        })
      )
  },
  view: (h, model) => {
    const props = h.props
    const profile = model.profile
    const allTeams = model.fetchedTeams.length > 0 ? model.fetchedTeams : props.teams
    const activeTeam =
      props.activeTeamId !== null ? (allTeams.find((t) => t.id === props.activeTeamId) ?? null) : null
    const workspaceName = activeTeam?.name ?? "Personal"
    const isTeamWorkspace = activeTeam !== null
    const canManageTeam =
      activeTeam !== null && (activeTeam.role === "owner" || activeTeam.role === "admin")

    const effectiveBalanceMicros =
      profile !== null ? profile.balanceUsdMicros : props.balanceUsdMicros
    const effectivePlanLabel =
      profile?.planLabel ?? (effectiveBalanceMicros > 0 || isTeamWorkspace ? "Pro" : "Free / Local")
    const effectiveBillingModel = profile?.billingModelLabel ?? "Pay as you go"

    if (props.section === "billing") {
      return ConsoleBillingPanel(h, {
        balanceUsdMicros: effectiveBalanceMicros,
        planLabel: effectivePlanLabel,
        billingModelLabel: effectiveBillingModel,
        nearestExpiryMs: profile?.nearestExpiryMs ?? null,
        hasExpiringCredits: profile?.hasExpiringCredits ?? false,
        monthSpendUsdMicros: profile?.monthSpendUsdMicros ?? props.monthSpendUsdMicros,
        monthlyBudgetUsdMicros: profile?.monthlyBudgetUsdMicros ?? null,
        topUpPresetsUsd: profile?.topUpPresetsUsd ?? [10, 25, 50, 100],
        stripeTopUpConfigured: profile?.stripeTopUpConfigured ?? true,
        stripePortalAvailable: profile?.stripePortalAvailable ?? false,
        paymentMethod: profile?.paymentMethod ?? null,
        billingEmail: profile?.billingEmail ?? profile?.email ?? props.email,
        billingAddress: profile?.billingAddress ?? null,
        autoRecharge: profile?.autoRecharge ?? {
          enabled: false,
          thresholdUsd: 10,
          rechargeAmountUsd: 25,
          updatedAtMs: null
        },
        history: model.history,
        selectedHistoryId: model.selectedHistoryId,
        addFundsOpen: model.addFundsOpen,
        selectedTopUpUsd: model.selectedTopUpUsd,
        customTopUpDraft: model.customTopUpDraft,
        checkoutBusy: model.checkoutBusy,
        redeemOpen: model.redeemOpen,
        redeemCodeDraft: model.redeemCodeDraft,
        redeemBusy: model.redeemBusy,
        autoRechargeOpen: model.autoRechargeOpen,
        autoRechargeThresholdDraft: model.autoRechargeThresholdDraft,
        autoRechargeAmountDraft: model.autoRechargeAmountDraft,
        autoRechargeBusy: model.autoRechargeBusy,
        editingEmail: model.editingEmail,
        emailDraft: model.emailDraft,
        savingEmail: model.savingEmail,
        editingAddress: model.editingAddress,
        addressLine1Draft: model.addressLine1Draft,
        addressLine2Draft: model.addressLine2Draft,
        addressCityDraft: model.addressCityDraft,
        addressStateDraft: model.addressStateDraft,
        addressPostalDraft: model.addressPostalDraft,
        addressCountryDraft: model.addressCountryDraft,
        savingAddress: model.savingAddress,
        portalBusy: model.portalBusy,
        notice: model.notice,
        error: model.error,
        onToggleAddFunds: (open) => SettingsConsoleMessage.ToggledAddFunds({ open }),
        onSelectTopUpUsd: (amountUsd) => SettingsConsoleMessage.SelectedTopUpUsd({ amountUsd }),
        onChangeCustomTopUp: (value) => SettingsConsoleMessage.ChangedCustomTopUp({ value }),
        onSubmitTopUp: SettingsConsoleMessage.SubmittedTopUp(),
        onToggleRedeem: (open) => SettingsConsoleMessage.ToggledRedeem({ open }),
        onChangeRedeemCode: (value) => SettingsConsoleMessage.ChangedRedeemCode({ value }),
        onSubmitRedeem: SettingsConsoleMessage.SubmittedRedeem(),
        onToggleAutoRecharge: (enabled) => SettingsConsoleMessage.ToggledAutoRecharge({ enabled }),
        onToggleAutoRechargeConfig: (open) =>
          SettingsConsoleMessage.ToggledAutoRechargeConfig({ open }),
        onChangeAutoRechargeThreshold: (value) =>
          SettingsConsoleMessage.ChangedAutoRechargeThreshold({ value }),
        onChangeAutoRechargeAmount: (value) =>
          SettingsConsoleMessage.ChangedAutoRechargeAmount({ value }),
        onSaveAutoRecharge: SettingsConsoleMessage.SavedAutoRecharge(),
        onManagePaymentMethod: SettingsConsoleMessage.ClickedManagePayment(),
        onToggleEditEmail: (open) => SettingsConsoleMessage.ToggledEditEmail({ open }),
        onChangeEmailDraft: (value) => SettingsConsoleMessage.ChangedEmailDraft({ value }),
        onSaveEmail: SettingsConsoleMessage.SavedEmail(),
        onToggleEditAddress: (open) => SettingsConsoleMessage.ToggledEditAddress({ open }),
        onChangeAddressField: (field, value) =>
          SettingsConsoleMessage.ChangedAddressField({ field, value }),
        onSaveAddress: SettingsConsoleMessage.SavedAddress(),
        onExportCsv: SettingsConsoleMessage.ExportedBillingCsv(),
        onSelectHistoryRow: (id) => SettingsConsoleMessage.SelectedHistoryRow({ id })
      })
    }

    if (props.section === "api-keys") {
      return ConsoleApiKeysPanel(h, {
        baseUrl: resolveApiBaseUrl(),
        keys: model.apiKeys,
        workspaces: allTeams.map((t) => ({ id: t.id, name: t.name })),
        searchQuery: model.keySearch,
        workspaceFilter: model.keyWorkspaceFilter,
        statusFilter: model.keyStatusFilter,
        createModalOpen: model.createModalOpen,
        createAdvancedOpen: model.createAdvancedOpen,
        newKeyName: model.newKeyName,
        newKeyExpiry: model.newKeyExpiry,
        newKeyWorkspaceId: model.newKeyWorkspaceId,
        newKeyMinTier: model.newKeyMinTier,
        newKeyCacheMode: model.newKeyCacheMode,
        creatingKey: model.creatingKey,
        rotatingKeyId: model.rotatingKeyId,
        revokingKeyId: model.revokingKeyId,
        newlyMintedKey: model.newlyMintedKey,
        notice: model.notice,
        error: model.error,
        onChangeSearch: (query) => SettingsConsoleMessage.ChangedKeySearch({ query }),
        onChangeWorkspaceFilter: (workspaceId) =>
          SettingsConsoleMessage.ChangedKeyWorkspaceFilter({ workspaceId }),
        onChangeStatusFilter: (status) => SettingsConsoleMessage.ChangedKeyStatusFilter({ status }),
        onOpenCreateModal: SettingsConsoleMessage.OpenedCreateKeyModal(),
        onCloseCreateModal: SettingsConsoleMessage.ClosedCreateKeyModal(),
        onChangeNewKeyName: (value) => SettingsConsoleMessage.ChangedNewKeyName({ value }),
        onChangeNewKeyExpiry: (preset) => SettingsConsoleMessage.ChangedNewKeyExpiry({ preset }),
        onChangeNewKeyWorkspace: (workspaceId) =>
          SettingsConsoleMessage.ChangedNewKeyWorkspace({ workspaceId }),
        onChangeNewKeyMinTier: (tier) => SettingsConsoleMessage.ChangedNewKeyMinTier({ tier }),
        onChangeNewKeyCacheMode: (mode) => SettingsConsoleMessage.ChangedNewKeyCacheMode({ mode }),
        onToggleCreateAdvanced: (open) => SettingsConsoleMessage.ToggledCreateAdvanced({ open }),
        onSubmitCreateKey: SettingsConsoleMessage.SubmittedCreateKey(),
        onDismissMintedKey: SettingsConsoleMessage.DismissedMintedKey(),
        onRotateKey: (keyId) => SettingsConsoleMessage.ClickedRotateKey({ keyId }),
        onRevokeKey: (keyId) => SettingsConsoleMessage.ClickedRevokeKey({ keyId })
      })
    }

    if (props.section === "usage") {
      const byModel = model.fetchedByModel.length > 0 ? model.fetchedByModel : props.usageByModel
      return ConsoleUsagePanel(h, {
        hourlySeries: props.usageHourlySeries,
        dailySeries: props.usageDailySeries,
        byModel,
        period: model.usagePeriod,
        granularity: model.usageGranularity,
        trafficFilter: model.usageTraffic,
        breakdownMetric: model.usageBreakdownMetric,
        timeZonePref: props.timeZonePref,
        activeTimeZone: props.activeTimeZone,
        selectedBucketMs: model.selectedBucketMs,
        lifetimeTokens: props.lifetimeTokens,
        lifetimeInputTokens: props.lifetimeInputTokens,
        lifetimeOutputTokens: props.lifetimeOutputTokens,
        lifetimeReasoningTokens: props.lifetimeReasoningTokens,
        lifetimeCachedTokens: props.lifetimeCachedTokens,
        lifetimeRequests: props.lifetimeRequests,
        lifetimeUsdMicros: props.lifetimeUsdMicros,
        savedUsdMicros: model.savedUsdMicros,
        onChangeTraffic: (traffic) => SettingsConsoleMessage.ChangedUsageTraffic({ traffic }),
        onChangePeriod: (period) => SettingsConsoleMessage.ChangedUsagePeriod({ period }),
        onChangeGranularity: (granularity) =>
          SettingsConsoleMessage.ChangedUsageGranularity({ granularity }),
        onChangeTimeZone: (timeZone) => SettingsConsoleMessage.ChangedTimeZone({ timeZone }),
        onChangeBreakdownMetric: (metric) =>
          SettingsConsoleMessage.ChangedUsageBreakdownMetric({ metric }),
        onSelectBucket: (bucketStartMs) =>
          SettingsConsoleMessage.SelectedUsageBucket({ bucketStartMs }),
        onRefresh: SettingsConsoleMessage.ClickedRefreshUsage(),
        onExportCsv: SettingsConsoleMessage.ExportedUsageCsv()
      })
    }

    if (props.section === "rate-limits") {
      const rateLimits =
        profile?.rateLimits ??
        resolveRateLimitsForPlan({
          plan: effectiveBalanceMicros > 0 || isTeamWorkspace ? "pro" : "local",
          monthSpendUsdMicros: props.monthSpendUsdMicros,
          monthlyBudgetUsdMicros: null
        })
      return ConsoleRateLimitsPanel(h, {
        rateLimits,
        budgetDraftUsd: model.budgetDraftUsd,
        savingBudget: model.savingBudget,
        notice: model.notice,
        error: model.error,
        onChangeBudgetDraft: (value) => SettingsConsoleMessage.ChangedBudgetDraft({ value }),
        onSaveBudget: SettingsConsoleMessage.SavedBudget(),
        onClearBudget: SettingsConsoleMessage.ClearedBudget()
      })
    }

    if (props.section === "members") {
      return ConsoleMembersPanel(h, {
        workspaceName,
        isTeamWorkspace,
        canManage: canManageTeam,
        members: model.members.map((m) => ({
          ...m,
          isSelf: m.accountId === props.accountId
        })),
        invitations: model.invitations,
        inviteEmailDraft: model.inviteEmailDraft,
        inviteRoleDraft: model.inviteRoleDraft,
        inviting: model.invitingMember,
        notice: model.notice,
        error: model.error,
        onChangeInviteEmail: (value) => SettingsConsoleMessage.ChangedInviteEmail({ value }),
        onChangeInviteRole: (role) => SettingsConsoleMessage.ChangedInviteRole({ role }),
        onSubmitInvite: SettingsConsoleMessage.SubmittedInvite(),
        onUpdateRole: (memberId, role) => SettingsConsoleMessage.ChangedMemberRole({ memberId, role }),
        onRemoveMember: (memberId) => SettingsConsoleMessage.ClickedRemoveMember({ memberId }),
        onRevokeInvitation: (inviteId) => SettingsConsoleMessage.ClickedRevokeInvitation({ inviteId })
      })
    }

    if (props.section === "workspaces") {
      return ConsoleWorkspacesPanel(h, {
        workspaces: [
          {
            id: null,
            name: "Personal",
            planLabel: effectivePlanLabel,
            memberCount: 1,
            active: props.activeTeamId === null
          },
          ...allTeams.map((t) => ({
            id: t.id,
            name: t.name,
            planLabel: t.plan === "enterprise" ? "Enterprise" : "Pro",
            memberCount: t.memberCount,
            active: props.activeTeamId === t.id
          }))
        ],
        pendingInvitations: model.pendingWorkspaceInvitations,
        acceptingInviteId: model.acceptingInviteId,
        newWorkspaceName: model.newWorkspaceName,
        creatingWorkspace: model.creatingWorkspace,
        notice: model.notice,
        error: model.error,
        onChangeNewWorkspaceName: (value) =>
          SettingsConsoleMessage.ChangedNewWorkspaceName({ value }),
        onSubmitCreateWorkspace: SettingsConsoleMessage.SubmittedCreateWorkspace(),
        onSelectWorkspace: (teamId) => SettingsConsoleMessage.SelectedWorkspace({ teamId }),
        onAcceptInvitation: (inviteId) =>
          SettingsConsoleMessage.ClickedAcceptInvitation({ inviteId })
      })
    }

    if (props.section === "privacy") {
      return ConsolePrivacyPanel(h, {
        zdrPreferred: profile?.zdrPreferred ?? true,
        encryptionTier: profile?.encryptionTier ?? "pro_tee",
        offlineSyncPreference: profile?.offlineSyncPreference ?? "selective",
        promptCacheMode: profile?.promptCacheMode ?? "on",
        saving: model.savingPrivacy,
        notice: model.notice,
        error: model.error,
        onToggleZdr: (enabled) => SettingsConsoleMessage.ToggledZdr({ enabled }),
        onChangeEncryptionTier: (tier) => SettingsConsoleMessage.ChangedEncryptionTier({ tier }),
        onChangeOfflineSync: (pref) => SettingsConsoleMessage.ChangedOfflineSync({ pref }),
        onChangePromptCache: (mode) => SettingsConsoleMessage.ChangedPromptCache({ mode })
      })
    }

    // Default: Overview ("general")
    return ConsoleOrgOverviewPanel(h, {
      workspaceName,
      workspaceId: activeTeam?.id ?? props.accountId,
      isTeamWorkspace,
      canRenameWorkspace: canManageTeam,
      canLeaveWorkspace: isTeamWorkspace && activeTeam?.role !== "owner",
      renamingWorkspace: model.renamingWorkspace,
      workspaceNameDraft: model.workspaceNameDraft,
      savingWorkspaceName: model.savingWorkspaceName,
      planLabel: effectivePlanLabel,
      billingModelLabel: effectiveBillingModel,
      billingEmail: profile?.billingEmail ?? profile?.email ?? props.email,
      billingAddress: profile?.billingAddress ?? null,
      displayName: props.displayName,
      email: props.email,
      accountId: props.accountId,
      timeZonePref: props.timeZonePref,
      activeTimeZone: props.activeTimeZone,
      openAdvancedIds: props.openAdvancedIds,
      notice: model.notice,
      error: model.error,
      onToggleRenameWorkspace: (open) => SettingsConsoleMessage.ToggledRenameWorkspace({ open }),
      onChangeWorkspaceNameDraft: (value) =>
        SettingsConsoleMessage.ChangedWorkspaceNameDraft({ value }),
      onSaveWorkspaceName: SettingsConsoleMessage.SavedWorkspaceName(),
      onEditBillingEmail: SettingsConsoleMessage.ClickedGoBillingEmail(),
      onEditBillingAddress: SettingsConsoleMessage.ClickedGoBillingAddress(),
      onChangeTimeZone: (timeZone) => SettingsConsoleMessage.ChangedTimeZone({ timeZone }),
      onToggleAdvanced: (id, open) => SettingsConsoleMessage.ToggledAdvanced({ id, open }),
      onLeaveWorkspace: SettingsConsoleMessage.ClickedLeaveWorkspace(),
      onLogOut: SettingsConsoleMessage.ClickedLogOut()
    })
  }
})
