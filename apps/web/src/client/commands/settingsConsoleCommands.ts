import {
  ApiKeyExpiryPresetSchema,
  BillingAddressSchema,
  BillingHistoryRowSchema,
  BillingProfileResponseSchema,
  computeApiKeyExpiryMs,
  type ApiKeyExpiryPreset,
  type BillingAddress,
  type BillingHistoryRow,
  type BillingProfileResponse
} from "@openagentsinc/shared/billing.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  GatewayPromptCacheModeSchema,
  MeshApiKeySummarySchema,
  MeshPrivacyTierSchema,
  type MeshApiKeySummary
} from "@openagentsinc/shared/mesh.ts"
import { EncryptionTierSchema, OfflineSyncPreferenceSchema } from "@openagentsinc/shared/mode.ts"
import { TeamRole } from "@openagentsinc/shared/teams-projects.ts"
import { UsageModelBreakdown, UsageTimeBucket } from "@openagentsinc/shared/usage.ts"
import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"

export const ConsoleSectionSchema = Schema.Literals([
  "general",
  "billing",
  "api-keys",
  "usage",
  "rate-limits",
  "members",
  "workspaces",
  "privacy"
])
export type ConsoleSection = typeof ConsoleSectionSchema.Type

export const ConsoleTeamOptionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  plan: Schema.String,
  memberCount: Schema.Number,
  role: Schema.String
})
export type ConsoleTeamOption = typeof ConsoleTeamOptionSchema.Type

export const ConsoleMemberRowSchema = Schema.Struct({
  accountId: Schema.String,
  displayName: Schema.String,
  email: Schema.String,
  role: TeamRole
})
export type ConsoleMemberRow = typeof ConsoleMemberRowSchema.Type

export const ConsoleInviteRowSchema = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  role: TeamRole
})
export type ConsoleInviteRow = typeof ConsoleInviteRowSchema.Type

export const ConsolePendingWorkspaceInviteSchema = Schema.Struct({
  id: Schema.String,
  teamName: Schema.String,
  role: TeamRole
})
export type ConsolePendingWorkspaceInvite = typeof ConsolePendingWorkspaceInviteSchema.Type

export const SettingsConsolePanelProps = Schema.Struct({
  section: ConsoleSectionSchema,
  activeTeamId: Schema.NullOr(Schema.String),
  teams: Schema.Array(ConsoleTeamOptionSchema),
  displayName: Schema.String,
  email: Schema.String,
  accountId: Schema.String,
  balanceUsdMicros: Schema.Number,
  monthSpendUsdMicros: Schema.Number,
  timeZonePref: Schema.String,
  activeTimeZone: Schema.String,
  openAdvancedIds: Schema.Array(Schema.String),
  usageHourlySeries: Schema.Array(UsageTimeBucket),
  usageDailySeries: Schema.Array(UsageTimeBucket),
  usageByModel: Schema.Array(UsageModelBreakdown),
  lifetimeTokens: Schema.Number,
  lifetimeInputTokens: Schema.Number,
  lifetimeOutputTokens: Schema.Number,
  lifetimeReasoningTokens: Schema.Number,
  lifetimeCachedTokens: Schema.Number,
  lifetimeRequests: Schema.Number,
  lifetimeUsdMicros: Schema.Number
})
export type SettingsConsolePanelProps = typeof SettingsConsolePanelProps.Type

export const SettingsConsoleModel = Schema.Struct({
  loadedKey: Schema.NullOr(Schema.String),
  refreshTick: Schema.Number,
  loading: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),

  // Live billing profile + history
  profile: Schema.NullOr(BillingProfileResponseSchema),
  history: Schema.Array(BillingHistoryRowSchema),
  selectedHistoryId: Schema.NullOr(Schema.String),

  // Billing UI controls
  addFundsOpen: Schema.Boolean,
  selectedTopUpUsd: Schema.Number,
  customTopUpDraft: Schema.String,
  checkoutBusy: Schema.Boolean,

  redeemOpen: Schema.Boolean,
  redeemCodeDraft: Schema.String,
  redeemBusy: Schema.Boolean,

  autoRechargeOpen: Schema.Boolean,
  autoRechargeThresholdDraft: Schema.String,
  autoRechargeAmountDraft: Schema.String,
  autoRechargeBusy: Schema.Boolean,

  editingEmail: Schema.Boolean,
  emailDraft: Schema.String,
  savingEmail: Schema.Boolean,

  editingAddress: Schema.Boolean,
  addressLine1Draft: Schema.String,
  addressLine2Draft: Schema.String,
  addressCityDraft: Schema.String,
  addressStateDraft: Schema.String,
  addressPostalDraft: Schema.String,
  addressCountryDraft: Schema.String,
  savingAddress: Schema.Boolean,
  portalBusy: Schema.Boolean,

  // API keys state
  apiKeys: Schema.Array(MeshApiKeySummarySchema),
  keySearch: Schema.String,
  keyWorkspaceFilter: Schema.String,
  keyStatusFilter: Schema.Literals(["active", "revoked", "all"]),
  createModalOpen: Schema.Boolean,
  createAdvancedOpen: Schema.Boolean,
  newKeyName: Schema.String,
  newKeyExpiry: ApiKeyExpiryPresetSchema,
  newKeyWorkspaceId: Schema.String,
  newKeyMinTier: MeshPrivacyTierSchema,
  newKeyCacheMode: GatewayPromptCacheModeSchema,
  creatingKey: Schema.Boolean,
  rotatingKeyId: Schema.NullOr(Schema.String),
  revokingKeyId: Schema.NullOr(Schema.String),
  newlyMintedKey: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      secret: Schema.String
    })
  ),

  // Usage state
  usagePeriod: Schema.Literals(["24h", "7d", "30d", "90d"]),
  usageGranularity: Schema.Literals(["daily", "hourly"]),
  usageTraffic: Schema.Literals(["all", "chat", "api"]),
  usageBreakdownMetric: Schema.Literals([
    "inputTokens",
    "outputTokens",
    "cachedTokens",
    "usdMicros",
    "requests"
  ]),
  selectedBucketMs: Schema.NullOr(Schema.Number),
  fetchedByModel: Schema.Array(UsageModelBreakdown),
  savedUsdMicros: Schema.Number,

  // Org / Members / Workspaces / Rate limits state
  renamingWorkspace: Schema.Boolean,
  workspaceNameDraft: Schema.String,
  savingWorkspaceName: Schema.Boolean,
  members: Schema.Array(ConsoleMemberRowSchema),
  invitations: Schema.Array(ConsoleInviteRowSchema),
  pendingWorkspaceInvitations: Schema.Array(ConsolePendingWorkspaceInviteSchema),
  acceptingInviteId: Schema.NullOr(Schema.String),
  inviteEmailDraft: Schema.String,
  inviteRoleDraft: Schema.Literals(["admin", "member", "viewer"]),
  invitingMember: Schema.Boolean,
  newWorkspaceName: Schema.String,
  creatingWorkspace: Schema.Boolean,
  fetchedTeams: Schema.Array(ConsoleTeamOptionSchema),
  budgetDraftUsd: Schema.String,
  savingBudget: Schema.Boolean,
  savingPrivacy: Schema.Boolean
})
export type SettingsConsoleModel = typeof SettingsConsoleModel.Type

export const SettingsConsoleMessage = UiSchema.TaggedEnum({
  Noop: {},
  RequestedLoad: { key: Schema.String },
  SettledBillingLoad: {
    key: Schema.String,
    profile: Schema.NullOr(BillingProfileResponseSchema),
    history: Schema.Array(BillingHistoryRowSchema),
    error: Schema.NullOr(Schema.String)
  },
  SettledApiKeysLoad: {
    key: Schema.String,
    keys: Schema.Array(MeshApiKeySummarySchema),
    error: Schema.NullOr(Schema.String)
  },
  SettledUsageExtrasLoad: {
    key: Schema.String,
    byModel: Schema.Array(UsageModelBreakdown),
    savedUsdMicros: Schema.Number
  },
  SettledTeamLoad: {
    key: Schema.String,
    members: Schema.Array(ConsoleMemberRowSchema),
    invitations: Schema.Array(ConsoleInviteRowSchema),
    pendingWorkspaceInvitations: Schema.Array(ConsolePendingWorkspaceInviteSchema),
    teams: Schema.Array(ConsoleTeamOptionSchema),
    error: Schema.NullOr(Schema.String)
  },
  SettledProfilePatch: {
    profile: Schema.NullOr(BillingProfileResponseSchema),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SettledCheckout: { error: Schema.NullOr(Schema.String) },
  SettledPortal: { error: Schema.NullOr(Schema.String) },
  SettledRedeem: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SettledAutoRecharge: {
    ok: Schema.Boolean,
    enabled: Schema.Boolean,
    thresholdUsd: Schema.Number,
    rechargeAmountUsd: Schema.Number,
    error: Schema.NullOr(Schema.String)
  },
  SettledCreateKey: {
    ok: Schema.Boolean,
    key: Schema.NullOr(MeshApiKeySummarySchema),
    secret: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SettledKeyMutation: {
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SettledWorkspaceCreated: {
    teamId: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SettledOrgMutation: {
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    switchedToPersonal: Schema.optional(Schema.Boolean)
  },

  // Billing interactions
  ToggledAddFunds: { open: Schema.Boolean },
  SelectedTopUpUsd: { amountUsd: Schema.Number },
  ChangedCustomTopUp: { value: Schema.String },
  SubmittedTopUp: {},
  ToggledRedeem: { open: Schema.Boolean },
  ChangedRedeemCode: { value: Schema.String },
  SubmittedRedeem: {},
  ToggledAutoRecharge: { enabled: Schema.Boolean },
  ToggledAutoRechargeConfig: { open: Schema.Boolean },
  ChangedAutoRechargeThreshold: { value: Schema.String },
  ChangedAutoRechargeAmount: { value: Schema.String },
  SavedAutoRecharge: {},
  ClickedManagePayment: {},
  ToggledEditEmail: { open: Schema.Boolean },
  ChangedEmailDraft: { value: Schema.String },
  SavedEmail: {},
  ToggledEditAddress: { open: Schema.Boolean },
  ChangedAddressField: {
    field: Schema.Literals(["line1", "line2", "city", "state", "postalCode", "country"]),
    value: Schema.String
  },
  SavedAddress: {},
  ExportedBillingCsv: {},
  SelectedHistoryRow: { id: Schema.NullOr(Schema.String) },

  // API keys interactions
  ChangedKeySearch: { query: Schema.String },
  ChangedKeyWorkspaceFilter: { workspaceId: Schema.String },
  ChangedKeyStatusFilter: { status: Schema.Literals(["active", "revoked", "all"]) },
  OpenedCreateKeyModal: {},
  ClosedCreateKeyModal: {},
  ChangedNewKeyName: { value: Schema.String },
  ChangedNewKeyExpiry: { preset: ApiKeyExpiryPresetSchema },
  ChangedNewKeyWorkspace: { workspaceId: Schema.String },
  ChangedNewKeyMinTier: { tier: MeshPrivacyTierSchema },
  ChangedNewKeyCacheMode: { mode: GatewayPromptCacheModeSchema },
  ToggledCreateAdvanced: { open: Schema.Boolean },
  SubmittedCreateKey: {},
  DismissedMintedKey: {},
  ClickedRotateKey: { keyId: Schema.String },
  ClickedRevokeKey: { keyId: Schema.String },

  // Usage interactions
  ChangedUsageTraffic: { traffic: Schema.Literals(["all", "chat", "api"]) },
  ChangedUsagePeriod: { period: Schema.Literals(["24h", "7d", "30d", "90d"]) },
  ChangedUsageGranularity: { granularity: Schema.Literals(["daily", "hourly"]) },
  ChangedUsageBreakdownMetric: {
    metric: Schema.Literals([
      "inputTokens",
      "outputTokens",
      "cachedTokens",
      "usdMicros",
      "requests"
    ])
  },
  SelectedUsageBucket: { bucketStartMs: Schema.NullOr(Schema.Number) },
  ChangedTimeZone: { timeZone: Schema.String },
  ClickedRefreshUsage: {},
  ExportedUsageCsv: {},

  // Org / Members / Workspaces / Rate limits / Privacy interactions
  ToggledRenameWorkspace: { open: Schema.Boolean },
  ChangedWorkspaceNameDraft: { value: Schema.String },
  SavedWorkspaceName: {},
  ClickedGoBillingEmail: {},
  ClickedGoBillingAddress: {},
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  ClickedLeaveWorkspace: {},
  ClickedLogOut: {},

  ChangedInviteEmail: { value: Schema.String },
  ChangedInviteRole: { role: Schema.Literals(["admin", "member", "viewer"]) },
  SubmittedInvite: {},
  ChangedMemberRole: { memberId: Schema.String, role: TeamRole },
  ClickedRemoveMember: { memberId: Schema.String },
  ClickedRevokeInvitation: { inviteId: Schema.String },

  ChangedNewWorkspaceName: { value: Schema.String },
  SubmittedCreateWorkspace: {},
  SelectedWorkspace: { teamId: Schema.NullOr(Schema.String) },
  ClickedAcceptInvitation: { inviteId: Schema.String },

  ChangedBudgetDraft: { value: Schema.String },
  SavedBudget: {},
  ClearedBudget: {},

  ToggledZdr: { enabled: Schema.Boolean },
  ChangedEncryptionTier: { tier: EncryptionTierSchema },
  ChangedOfflineSync: { pref: OfflineSyncPreferenceSchema },
  ChangedPromptCache: { mode: GatewayPromptCacheModeSchema }
})
export type SettingsConsoleMessage = typeof SettingsConsoleMessage.Type

export const SettingsConsoleEmit = UiSchema.TaggedEnum({
  ChangedTimeZone: { timeZone: Schema.String },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  RequestedRefreshBalance: {},
  RequestedNav: { nav: Schema.String },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  RequestedSignOut: {}
})

const readJsonObject = async (res: Response): Promise<Record<string, unknown>> => {
  try {
    const raw: unknown = await res.json()
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  } catch (err) {
    recordNonFatalError("SettingsConsolePanel", err, "readJsonObject")
    return {}
  }
}

const teamQuerySuffix = (teamId: string | null): string =>
  teamId && teamId.trim().length > 0 ? `?teamId=${encodeURIComponent(teamId.trim())}` : ""

export const triggerClientCsvDownload = (filename: string, csv: string): void => {
  if (typeof window === "undefined" || typeof document === "undefined") return
  try {
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = filename
    link.style.display = "none"
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    queueMicrotask(() => URL.revokeObjectURL(url))
  } catch (err) {
    recordNonFatalError("SettingsConsolePanel", err, "csvDownload")
  }
}

export const LoadBillingConsoleCmd = Command.make(
  "openagents/SettingsConsoleLoadBilling",
  {
    args: {
      key: Schema.String,
      teamId: Schema.NullOr(Schema.String),
      includeHistory: Schema.Boolean
    },
    mode: "switch"
  },
  ({ key, teamId, includeHistory }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const qs = teamQuerySuffix(teamId)
        const fetchOpts = {
          credentials: "same-origin" as const,
          cache: "no-store" as const,
          timeoutMs: 12_000
        }
        const [profileRes, historyRes] = await Promise.all([
          defaultApiHttpBoundary.fetch(`/api/billing/profile${qs}`, fetchOpts),
          includeHistory
            ? defaultApiHttpBoundary.fetch(`/api/billing/history${qs}`, fetchOpts)
            : Promise.resolve(null)
        ])
        let profile: BillingProfileResponse | null = null
        let error: string | null = null
        if (profileRes.ok) {
          const decoded = Schema.decodeUnknownOption(BillingProfileResponseSchema)(
            await readJsonObject(profileRes)
          )
          if (decoded._tag === "Some") {
            profile = decoded.value
          }
        } else if (profileRes.status !== 401 && profileRes.status !== 403) {
          const data = await readJsonObject(profileRes)
          error = typeof data["error"] === "string" ? data["error"] : `Load failed (${profileRes.status}).`
        }
        const history: Array<BillingHistoryRow> = []
        if (historyRes && historyRes.ok) {
          const data = await readJsonObject(historyRes)
          const rawRows = Array.isArray(data["history"])
            ? data["history"]
            : Array.isArray(data["rows"])
              ? data["rows"]
              : []
          for (const item of rawRows) {
            const parsed = Schema.decodeUnknownOption(BillingHistoryRowSchema)(item)
            if (parsed._tag === "Some") history.push(parsed.value)
          }
        } else if (profile !== null && profile.history.length > 0) {
          history.push(...profile.history)
        }
        return SettingsConsoleMessage.SettledBillingLoad({ key, profile, history, error })
      } catch (err) {
        return SettingsConsoleMessage.SettledBillingLoad({
          key,
          profile: null,
          history: [],
          error: err instanceof Error ? err.message : "Unable to load billing profile."
        })
      }
    })
)

export const PatchBillingProfileCmd = Command.make(
  "openagents/SettingsConsolePatchBillingProfile",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      bodyJson: Schema.String,
      successNotice: Schema.String
    },
    mode: "queue"
  },
  ({ teamId, bodyJson, successNotice }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const qs = teamQuerySuffix(teamId)
        const res = await defaultApiHttpBoundary.fetch(`/api/billing/profile${qs}`, {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: bodyJson,
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledProfilePatch({
            profile: null,
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Update failed (${res.status}).`
          })
        }
        const decoded = Schema.decodeUnknownOption(BillingProfileResponseSchema)(
          data["profile"] ?? data
        )
        return SettingsConsoleMessage.SettledProfilePatch({
          profile: decoded._tag === "Some" ? decoded.value : null,
          notice: successNotice,
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledProfilePatch({
          profile: null,
          notice: null,
          error: err instanceof Error ? err.message : "Update failed."
        })
      }
    })
)

export const CreateCreditsCheckoutCmd = Command.make(
  "openagents/SettingsConsoleCreateCheckout",
  {
    args: {
      amountUsd: Schema.Number,
      teamId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ amountUsd, teamId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/credits/checkout", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            amountUsd,
            returnPath: "/settings/billing",
            ...(teamId ? { teamId } : {})
          }),
          timeoutMs: 15_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledCheckout({
            error: typeof data["error"] === "string" ? data["error"] : `Checkout failed (${res.status}).`
          })
        }
        const url = typeof data["url"] === "string" ? data["url"] : ""
        if (url.length > 0 && typeof window !== "undefined") {
          window.location?.assign?.(url)
        }
        return SettingsConsoleMessage.SettledCheckout({
          error: url.length > 0 ? null : "Missing checkout URL."
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledCheckout({
          error: err instanceof Error ? err.message : "Checkout failed."
        })
      }
    })
)

export const OpenBillingPortalCmd = Command.make(
  "openagents/SettingsConsoleOpenPortal",
  {
    args: { teamId: Schema.NullOr(Schema.String) },
    mode: "switch"
  },
  ({ teamId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/billing/portal", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            returnPath: "/settings/billing",
            ...(teamId ? { teamId } : {})
          }),
          timeoutMs: 15_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledPortal({
            error: typeof data["error"] === "string" ? data["error"] : `Portal unavailable (${res.status}).`
          })
        }
        const url = typeof data["url"] === "string" ? data["url"] : ""
        if (url.length > 0 && typeof window !== "undefined") {
          window.location?.assign?.(url)
        }
        return SettingsConsoleMessage.SettledPortal({
          error: url.length > 0 ? null : "Missing portal URL."
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledPortal({
          error: err instanceof Error ? err.message : "Portal unavailable."
        })
      }
    })
)

export const RedeemCreditCodeCmd = Command.make(
  "openagents/SettingsConsoleRedeemCode",
  {
    args: {
      code: Schema.String,
      teamId: Schema.NullOr(Schema.String)
    },
    mode: "queue"
  },
  ({ code, teamId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/credits/redeem", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: code.trim(), ...(teamId ? { teamId } : {}) }),
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledRedeem({
            ok: false,
            notice: null,
            error:
              typeof data["message"] === "string"
                ? data["message"]
                : typeof data["error"] === "string"
                  ? data["error"]
                  : `Redeem failed (${res.status}).`
          })
        }
        const micros =
          typeof data["amountUsdMicros"] === "number"
            ? data["amountUsdMicros"]
            : typeof data["creditedUsdMicros"] === "number"
              ? data["creditedUsdMicros"]
              : 0
        return SettingsConsoleMessage.SettledRedeem({
          ok: true,
          notice: `Redeemed ${formatUsdCredits(micros)}.`,
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledRedeem({
          ok: false,
          notice: null,
          error: err instanceof Error ? err.message : "Redeem failed."
        })
      }
    })
)

export const UpdateAutoRechargeCmd = Command.make(
  "openagents/SettingsConsoleUpdateAutoRecharge",
  {
    args: {
      enabled: Schema.Boolean,
      thresholdUsd: Schema.Number,
      rechargeAmountUsd: Schema.Number
    },
    mode: "queue"
  },
  ({ enabled, thresholdUsd, rechargeAmountUsd }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/v1/account/auto-recharge", {
          method: "PUT",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            enabled,
            threshold_usd: thresholdUsd,
            recharge_amount_usd: rechargeAmountUsd
          }),
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledAutoRecharge({
            ok: false,
            enabled: !enabled,
            thresholdUsd,
            rechargeAmountUsd,
            error:
              typeof data["message"] === "string"
                ? data["message"]
                : typeof data["error"] === "string"
                  ? data["error"]
                  : `Update failed (${res.status}).`
          })
        }
        const parsedThreshold = Number(data["threshold_usd"] ?? data["thresholdUsd"])
        const parsedRecharge = Number(data["recharge_amount_usd"] ?? data["rechargeAmountUsd"])
        return SettingsConsoleMessage.SettledAutoRecharge({
          ok: true,
          enabled: data["enabled"] === true,
          thresholdUsd:
            Number.isFinite(parsedThreshold) && parsedThreshold > 0
              ? parsedThreshold
              : thresholdUsd,
          rechargeAmountUsd:
            Number.isFinite(parsedRecharge) && parsedRecharge > 0
              ? parsedRecharge
              : rechargeAmountUsd,
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledAutoRecharge({
          ok: false,
          enabled: !enabled,
          thresholdUsd,
          rechargeAmountUsd,
          error: err instanceof Error ? err.message : "Update failed."
        })
      }
    })
)

export const LoadApiKeysCmd = Command.make(
  "openagents/SettingsConsoleLoadApiKeys",
  {
    args: { key: Schema.String },
    mode: "switch"
  },
  ({ key }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/mesh/api-keys", {
          credentials: "same-origin",
          cache: "no-store",
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledApiKeysLoad({
            key,
            keys: [],
            error:
              res.status === 401 || res.status === 403
                ? null
                : typeof data["error"] === "string"
                  ? data["error"]
                  : `Load failed (${res.status}).`
          })
        }
        const rawKeys = Array.isArray(data["keys"]) ? data["keys"] : []
        const keys: Array<MeshApiKeySummary> = []
        for (const item of rawKeys) {
          const decoded = Schema.decodeUnknownOption(MeshApiKeySummarySchema)(item)
          if (decoded._tag === "Some") keys.push(decoded.value)
        }
        return SettingsConsoleMessage.SettledApiKeysLoad({ key, keys, error: null })
      } catch (err) {
        return SettingsConsoleMessage.SettledApiKeysLoad({
          key,
          keys: [],
          error: err instanceof Error ? err.message : "Failed to load keys."
        })
      }
    })
)

export const CreateApiKeyCmd = Command.make(
  "openagents/SettingsConsoleCreateApiKey",
  {
    args: {
      label: Schema.String,
      expiryPreset: ApiKeyExpiryPresetSchema,
      teamId: Schema.NullOr(Schema.String),
      workspaceName: Schema.String,
      minTier: MeshPrivacyTierSchema,
      promptCacheMode: GatewayPromptCacheModeSchema
    },
    mode: "queue"
  },
  ({ label, expiryPreset, teamId, workspaceName, minTier, promptCacheMode }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const expiresAtMs = computeApiKeyExpiryMs(expiryPreset as ApiKeyExpiryPreset, Date.now())
        const res = await defaultApiHttpBoundary.fetch("/api/mesh/api-keys", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            label: label.trim(),
            scopes: ["mesh:inference"],
            minTier,
            promptCacheMode,
            ...(teamId ? { teamId } : {}),
            workspaceName,
            ...(expiresAtMs !== null ? { expiresAtMs } : {})
          }),
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledCreateKey({
            ok: false,
            key: null,
            secret: null,
            error: typeof data["error"] === "string" ? data["error"] : `Create failed (${res.status}).`
          })
        }
        const decoded = Schema.decodeUnknownOption(MeshApiKeySummarySchema)(data["key"])
        const secret = typeof data["secret"] === "string" ? data["secret"] : null
        return SettingsConsoleMessage.SettledCreateKey({
          ok: true,
          key: decoded._tag === "Some" ? decoded.value : null,
          secret,
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledCreateKey({
          ok: false,
          key: null,
          secret: null,
          error: err instanceof Error ? err.message : "Create failed."
        })
      }
    })
)

export const RotateApiKeyCmd = Command.make(
  "openagents/SettingsConsoleRotateApiKey",
  {
    args: {
      oldKeyId: Schema.String,
      label: Schema.String,
      teamId: Schema.NullOr(Schema.String),
      workspaceName: Schema.String,
      minTier: MeshPrivacyTierSchema,
      promptCacheMode: GatewayPromptCacheModeSchema,
      expiresAtMs: Schema.NullOr(Schema.Number)
    },
    mode: "queue"
  },
  ({ oldKeyId, label, teamId, workspaceName, minTier, promptCacheMode, expiresAtMs }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const createRes = await defaultApiHttpBoundary.fetch("/api/mesh/api-keys", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            label,
            scopes: ["mesh:inference"],
            minTier,
            promptCacheMode,
            ...(teamId ? { teamId } : {}),
            workspaceName,
            ...(expiresAtMs !== null ? { expiresAtMs } : {})
          }),
          timeoutMs: 12_000
        })
        const createData = await readJsonObject(createRes)
        if (!createRes.ok) {
          return SettingsConsoleMessage.SettledCreateKey({
            ok: false,
            key: null,
            secret: null,
            error:
              typeof createData["error"] === "string"
                ? createData["error"]
                : `Rotate failed (${createRes.status}).`
          })
        }
        await defaultApiHttpBoundary.fetch(`/api/mesh/api-keys/${encodeURIComponent(oldKeyId)}`, {
          method: "DELETE",
          credentials: "same-origin",
          timeoutMs: 12_000
        })
        const decoded = Schema.decodeUnknownOption(MeshApiKeySummarySchema)(createData["key"])
        const secret = typeof createData["secret"] === "string" ? createData["secret"] : null
        return SettingsConsoleMessage.SettledCreateKey({
          ok: true,
          key: decoded._tag === "Some" ? decoded.value : null,
          secret,
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledCreateKey({
          ok: false,
          key: null,
          secret: null,
          error: err instanceof Error ? err.message : "Rotate failed."
        })
      }
    })
)

export const RevokeApiKeyCmd = Command.make(
  "openagents/SettingsConsoleRevokeApiKey",
  {
    args: { keyId: Schema.String },
    mode: "queue"
  },
  ({ keyId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/mesh/api-keys/${encodeURIComponent(keyId)}`,
          { method: "DELETE", credentials: "same-origin", timeoutMs: 12_000 }
        )
        if (!res.ok) {
          const data = await readJsonObject(res)
          return SettingsConsoleMessage.SettledKeyMutation({
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Revoke failed (${res.status}).`
          })
        }
        return SettingsConsoleMessage.SettledKeyMutation({
          notice: "API key revoked.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledKeyMutation({
          notice: null,
          error: err instanceof Error ? err.message : "Revoke failed."
        })
      }
    })
)

export const LoadUsageExtrasCmd = Command.make(
  "openagents/SettingsConsoleLoadUsageExtras",
  {
    args: {
      key: Schema.String,
      teamId: Schema.NullOr(Schema.String),
      timeZone: Schema.String
    },
    mode: "switch"
  },
  ({ key, teamId, timeZone }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const params = new URLSearchParams()
        if (timeZone.trim().length > 0) params.set("tz", timeZone.trim())
        if (teamId && teamId.trim().length > 0) params.set("teamId", teamId.trim())
        const fetchOpts = {
          credentials: "same-origin" as const,
          cache: "no-store" as const,
          timeoutMs: 12_000
        }
        const [summaryRes, savingsRes] = await Promise.all([
          defaultApiHttpBoundary.fetch(`/api/v1/usage/summary?${params.toString()}`, fetchOpts),
          defaultApiHttpBoundary.fetch("/api/v1/usage/team-savings", fetchOpts).catch((err) => {
            recordNonFatalError("SettingsConsolePanel", err, "teamSavings")
            return null
          })
        ])
        const byModel: Array<typeof UsageModelBreakdown.Type> = []
        if (summaryRes.ok) {
          const data = await readJsonObject(summaryRes)
          const raw = Array.isArray(data["byModel"]) ? data["byModel"] : []
          for (const item of raw) {
            const decoded = Schema.decodeUnknownOption(UsageModelBreakdown)(item)
            if (decoded._tag === "Some") byModel.push(decoded.value)
          }
        }
        let savedUsdMicros = 0
        if (savingsRes && savingsRes.ok) {
          const data = await readJsonObject(savingsRes)
          if (typeof data["savedUsdMicros"] === "number" && Number.isFinite(data["savedUsdMicros"])) {
            savedUsdMicros = Math.max(0, Math.round(data["savedUsdMicros"]))
          } else if (typeof data["saved_usd"] === "string") {
            const parsed = Number(data["saved_usd"])
            if (Number.isFinite(parsed) && parsed > 0) {
              savedUsdMicros = Math.round(parsed * 1_000_000)
            }
          }
        }
        return SettingsConsoleMessage.SettledUsageExtrasLoad({ key, byModel, savedUsdMicros })
      } catch (err) {
        recordNonFatalError("SettingsConsolePanel", err, "loadUsageExtras")
        return SettingsConsoleMessage.SettledUsageExtrasLoad({
          key,
          byModel: [],
          savedUsdMicros: 0
        })
      }
    })
)

export const LoadTeamConsoleCmd = Command.make(
  "openagents/SettingsConsoleLoadTeam",
  {
    args: {
      key: Schema.String,
      teamId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ key, teamId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const fetchOpts = {
          credentials: "same-origin" as const,
          cache: "no-store" as const,
          timeoutMs: 12_000
        }
        const [teamsRes, detailRes] = await Promise.all([
          defaultApiHttpBoundary.fetch("/api/teams", fetchOpts),
          teamId
            ? defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}`, fetchOpts)
            : Promise.resolve(null)
        ])
        const teams: Array<ConsoleTeamOption> = []
        const pendingWorkspaceInvitations: Array<ConsolePendingWorkspaceInvite> = []
        if (teamsRes.ok) {
          const data = await readJsonObject(teamsRes)
          const rawTeams = Array.isArray(data["teams"]) ? data["teams"] : []
          for (const item of rawTeams) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            if (typeof rec["id"] === "string" && typeof rec["name"] === "string") {
              teams.push({
                id: rec["id"],
                name: rec["name"],
                plan: typeof rec["plan"] === "string" ? rec["plan"] : "pro",
                memberCount: typeof rec["memberCount"] === "number" ? rec["memberCount"] : 1,
                role: typeof rec["role"] === "string" ? rec["role"] : "member"
              })
            }
          }
          const rawPending = Array.isArray(data["pendingInvitations"])
            ? data["pendingInvitations"]
            : []
          for (const item of rawPending) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            const roleOpt = Schema.decodeUnknownOption(TeamRole)(rec["role"])
            if (
              typeof rec["id"] === "string" &&
              roleOpt._tag === "Some" &&
              (rec["status"] === undefined || rec["status"] === "pending")
            ) {
              pendingWorkspaceInvitations.push({
                id: rec["id"],
                teamName:
                  typeof rec["teamName"] === "string" && rec["teamName"].trim().length > 0
                    ? rec["teamName"].trim()
                    : "Workspace",
                role: roleOpt.value
              })
            }
          }
        }
        const members: Array<ConsoleMemberRow> = []
        const invitations: Array<ConsoleInviteRow> = []
        if (detailRes && detailRes.ok) {
          const data = await readJsonObject(detailRes)
          const rawMembers = Array.isArray(data["members"]) ? data["members"] : []
          for (const item of rawMembers) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            const roleOpt = Schema.decodeUnknownOption(TeamRole)(rec["role"])
            if (typeof rec["accountId"] === "string" && roleOpt._tag === "Some") {
              members.push({
                accountId: rec["accountId"],
                displayName:
                  typeof rec["displayName"] === "string" && rec["displayName"].trim().length > 0
                    ? rec["displayName"].trim()
                    : typeof rec["email"] === "string"
                      ? rec["email"]
                      : rec["accountId"],
                email: typeof rec["email"] === "string" ? rec["email"] : "",
                role: roleOpt.value
              })
            }
          }
          const rawInvites = Array.isArray(data["invitations"]) ? data["invitations"] : []
          for (const item of rawInvites) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            const roleOpt = Schema.decodeUnknownOption(TeamRole)(rec["role"])
            if (
              typeof rec["id"] === "string" &&
              typeof rec["email"] === "string" &&
              roleOpt._tag === "Some" &&
              rec["status"] === "pending"
            ) {
              invitations.push({
                id: rec["id"],
                email: rec["email"],
                role: roleOpt.value
              })
            }
          }
        }
        return SettingsConsoleMessage.SettledTeamLoad({
          key,
          members,
          invitations,
          pendingWorkspaceInvitations,
          teams,
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledTeamLoad({
          key,
          members: [],
          invitations: [],
          pendingWorkspaceInvitations: [],
          teams: [],
          error: err instanceof Error ? err.message : "Failed to load workspace."
        })
      }
    })
)

export const CreateWorkspaceCmd = Command.make(
  "openagents/SettingsConsoleCreateWorkspace",
  {
    args: { name: Schema.String },
    mode: "queue"
  },
  ({ name }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch("/api/teams", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: name.trim() }),
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledWorkspaceCreated({
            teamId: null,
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Create failed (${res.status}).`
          })
        }
        const team = data["team"] as Record<string, unknown> | undefined
        const teamId = typeof team?.["id"] === "string" ? team["id"] : null
        return SettingsConsoleMessage.SettledWorkspaceCreated({
          teamId,
          notice: "Workspace created.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledWorkspaceCreated({
          teamId: null,
          notice: null,
          error: err instanceof Error ? err.message : "Create failed."
        })
      }
    })
)

export const RenameWorkspaceCmd = Command.make(
  "openagents/SettingsConsoleRenameWorkspace",
  {
    args: { teamId: Schema.String, name: Schema.String },
    mode: "queue"
  },
  ({ teamId, name }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(`/api/teams/${encodeURIComponent(teamId)}`, {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: name.trim() }),
          timeoutMs: 12_000
        })
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledOrgMutation({
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Rename failed (${res.status}).`
          })
        }
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: "Workspace renamed.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: null,
          error: err instanceof Error ? err.message : "Rename failed."
        })
      }
    })
)

export const InviteMemberCmd = Command.make(
  "openagents/SettingsConsoleInviteMember",
  {
    args: {
      teamId: Schema.String,
      email: Schema.String,
      role: Schema.Literals(["admin", "member", "viewer"])
    },
    mode: "queue"
  },
  ({ teamId, email, role }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/${encodeURIComponent(teamId)}/members`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email: email.trim(), role }),
            timeoutMs: 12_000
          }
        )
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledOrgMutation({
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Invite failed (${res.status}).`
          })
        }
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: "Invitation sent.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: null,
          error: err instanceof Error ? err.message : "Invite failed."
        })
      }
    })
)

export const UpdateMemberRoleCmd = Command.make(
  "openagents/SettingsConsoleUpdateMemberRole",
  {
    args: {
      teamId: Schema.String,
      memberId: Schema.String,
      role: TeamRole
    },
    mode: "queue"
  },
  ({ teamId, memberId, role }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberId)}`,
          {
            method: "PATCH",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ role }),
            timeoutMs: 12_000
          }
        )
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledOrgMutation({
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Update failed (${res.status}).`
          })
        }
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: "Role updated.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: null,
          error: err instanceof Error ? err.message : "Update failed."
        })
      }
    })
)

export const RemoveMemberCmd = Command.make(
  "openagents/SettingsConsoleRemoveMember",
  {
    args: {
      teamId: Schema.String,
      memberId: Schema.String,
      isSelf: Schema.Boolean
    },
    mode: "queue"
  },
  ({ teamId, memberId, isSelf }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberId)}`,
          { method: "DELETE", credentials: "same-origin", timeoutMs: 12_000 }
        )
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledOrgMutation({
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Remove failed (${res.status}).`
          })
        }
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: isSelf ? "Left workspace." : "Member removed.",
          error: null,
          ...(isSelf ? { switchedToPersonal: true } : {})
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: null,
          error: err instanceof Error ? err.message : "Remove failed."
        })
      }
    })
)

export const RevokeInvitationCmd = Command.make(
  "openagents/SettingsConsoleRevokeInvitation",
  {
    args: { inviteId: Schema.String },
    mode: "queue"
  },
  ({ inviteId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/invitations/${encodeURIComponent(inviteId)}`,
          { method: "DELETE", credentials: "same-origin", timeoutMs: 12_000 }
        )
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledOrgMutation({
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Revoke failed (${res.status}).`
          })
        }
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: "Invitation revoked.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledOrgMutation({
          notice: null,
          error: err instanceof Error ? err.message : "Revoke failed."
        })
      }
    })
)

export const AcceptInvitationCmd = Command.make(
  "openagents/SettingsConsoleAcceptInvitation",
  {
    args: { inviteId: Schema.String },
    mode: "queue"
  },
  ({ inviteId }) =>
    Effect.promise<SettingsConsoleMessage>(async () => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/teams/invitations/${encodeURIComponent(inviteId)}/accept`,
          { method: "POST", credentials: "same-origin", timeoutMs: 12_000 }
        )
        const data = await readJsonObject(res)
        if (!res.ok) {
          return SettingsConsoleMessage.SettledWorkspaceCreated({
            teamId: null,
            notice: null,
            error: typeof data["error"] === "string" ? data["error"] : `Accept failed (${res.status}).`
          })
        }
        const team = data["team"] as Record<string, unknown> | undefined
        const teamId = typeof team?.["id"] === "string" ? team["id"] : null
        return SettingsConsoleMessage.SettledWorkspaceCreated({
          teamId,
          notice: "Joined workspace.",
          error: null
        })
      } catch (err) {
        return SettingsConsoleMessage.SettledWorkspaceCreated({
          teamId: null,
          notice: null,
          error: err instanceof Error ? err.message : "Accept failed."
        })
      }
    })
)

export const buildBillingAddressDraft = (
  addr: BillingAddress | null | undefined
): {
  readonly line1: string
  readonly line2: string
  readonly city: string
  readonly state: string
  readonly postalCode: string
  readonly country: string
} => ({
  line1: addr?.line1 ?? "",
  line2: addr?.line2 ?? "",
  city: addr?.city ?? "",
  state: addr?.state ?? "",
  postalCode: addr?.postalCode ?? "",
  country: addr?.country ?? ""
})

export { BillingAddressSchema }
