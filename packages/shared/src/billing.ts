import * as Schema from "effect/Schema"
import {
  AccountPlanSchema,
  EncryptionTierSchema,
  OfflineSyncPreferenceSchema,
  type AccountPlan
} from "./mode.ts"
import { GatewayPromptCacheModeSchema } from "./mesh.ts"

/**
 * Shared OpenAgents Pro & API Console Billing, Plan, Rate-Limit, and Privacy contracts.
 *
 * Strictly isomorphic (browser + WKWebView + Electron + Node; zero `node:*`).
 * Strictly USD credits only for OpenAgents v1.0 (zero Bitcoin/Lightning/sats/Wallet copy).
 */

export const BillingAddressSchema = Schema.Struct({
  line1: Schema.String,
  line2: Schema.optional(Schema.String),
  city: Schema.String,
  state: Schema.optional(Schema.String),
  postalCode: Schema.String,
  country: Schema.String
})
export type BillingAddress = typeof BillingAddressSchema.Type

export const PaymentMethodSummarySchema = Schema.Struct({
  brand: Schema.String,
  last4: Schema.String,
  expMonth: Schema.Number,
  expYear: Schema.Number
})
export type PaymentMethodSummary = typeof PaymentMethodSummarySchema.Type

export const AutoRechargeSummarySchema = Schema.Struct({
  enabled: Schema.Boolean,
  thresholdUsd: Schema.Number,
  rechargeAmountUsd: Schema.Number,
  updatedAtMs: Schema.NullOr(Schema.Number)
})
export type AutoRechargeSummary = typeof AutoRechargeSummarySchema.Type

export const CreditGrantHistoryItemSchema = Schema.Struct({
  grantId: Schema.String,
  grantType: Schema.String,
  initialMicros: Schema.Number,
  remainingMicros: Schema.Number,
  activeMicros: Schema.Number,
  grantedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  expired: Schema.Boolean,
  exhausted: Schema.Boolean
})
export type CreditGrantHistoryItem = typeof CreditGrantHistoryItemSchema.Type

export const BillingHistoryStatusSchema = Schema.Literals([
  "paid",
  "active",
  "expired",
  "settled",
  "failed",
  "draft"
])
export type BillingHistoryStatus = typeof BillingHistoryStatusSchema.Type

export const BillingHistoryRowSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["grant", "debit"]),
  typeLabel: Schema.String,
  amountUsdMicros: Schema.Number,
  remainingUsdMicros: Schema.NullOr(Schema.Number),
  expiresAtMs: Schema.NullOr(Schema.Number),
  createdAtMs: Schema.Number,
  status: BillingHistoryStatusSchema,
  reason: Schema.String,
  model: Schema.NullOr(Schema.String)
})
export type BillingHistoryRow = typeof BillingHistoryRowSchema.Type

export const WorkspaceRateLimitsSchema = Schema.Struct({
  plan: AccountPlanSchema,
  planLabel: Schema.String,
  billingModelLabel: Schema.String,
  requestsPerMinute: Schema.Number,
  inputTokensPerMinute: Schema.Number,
  outputTokensPerMinute: Schema.Number,
  concurrentSandboxes: Schema.Number,
  monthlyBudgetUsdMicros: Schema.NullOr(Schema.Number),
  monthSpendUsdMicros: Schema.Number,
  alert75Reached: Schema.Boolean,
  alert95Reached: Schema.Boolean
})
export type WorkspaceRateLimits = typeof WorkspaceRateLimitsSchema.Type

export const BillingProfileResponseSchema = Schema.Struct({
  accountId: Schema.String,
  scope: Schema.Literals(["personal", "team"]),
  teamId: Schema.NullOr(Schema.String),
  teamName: Schema.NullOr(Schema.String),
  displayName: Schema.String,
  email: Schema.NullOr(Schema.String),
  plan: AccountPlanSchema,
  planLabel: Schema.String,
  billingModelLabel: Schema.String,
  entitledForPro: Schema.Boolean,
  balanceUsdMicros: Schema.Number,
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  hasExpiringCredits: Schema.Boolean,
  monthSpendUsdMicros: Schema.Number,
  billingEmail: Schema.NullOr(Schema.String),
  billingAddress: Schema.NullOr(BillingAddressSchema),
  paymentMethod: Schema.NullOr(PaymentMethodSummarySchema),
  autoRecharge: AutoRechargeSummarySchema,
  topUpPresetsUsd: Schema.Array(Schema.Number),
  stripeTopUpConfigured: Schema.Boolean,
  stripePortalAvailable: Schema.Boolean,
  monthlyBudgetUsdMicros: Schema.NullOr(Schema.Number),
  zdrPreferred: Schema.Boolean,
  encryptionTier: EncryptionTierSchema,
  offlineSyncPreference: OfflineSyncPreferenceSchema,
  promptCacheMode: GatewayPromptCacheModeSchema,
  rateLimits: WorkspaceRateLimitsSchema,
  grants: Schema.Array(CreditGrantHistoryItemSchema),
  history: Schema.Array(BillingHistoryRowSchema),
  updatedMs: Schema.Number
})
export type BillingProfileResponse = typeof BillingProfileResponseSchema.Type

export const UpdateBillingProfileRequestSchema = Schema.Struct({
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  displayName: Schema.optional(Schema.String),
  billingEmail: Schema.optional(Schema.NullOr(Schema.String)),
  billingAddress: Schema.optional(Schema.NullOr(BillingAddressSchema)),
  monthlyBudgetUsdMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  zdrPreferred: Schema.optional(Schema.Boolean),
  encryptionTier: Schema.optional(EncryptionTierSchema),
  offlineSyncPreference: Schema.optional(OfflineSyncPreferenceSchema),
  promptCacheMode: Schema.optional(GatewayPromptCacheModeSchema)
})
export type UpdateBillingProfileRequest = typeof UpdateBillingProfileRequestSchema.Type

export const RedeemCodeRequestSchema = Schema.Struct({
  code: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String))
})
export type RedeemCodeRequest = typeof RedeemCodeRequestSchema.Type

export const RedeemCodeResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  grantId: Schema.optional(Schema.String),
  amountUsdMicros: Schema.optional(Schema.Number),
  expiresAtMs: Schema.optional(Schema.Number),
  balanceUsdMicros: Schema.optional(Schema.Number)
})
export type RedeemCodeResponse = typeof RedeemCodeResponseSchema.Type

export const BillingPortalResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
  url: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String)
})
export type BillingPortalResponse = typeof BillingPortalResponseSchema.Type

export const ApiKeyExpiryPresetSchema = Schema.Literals(["never", "30d", "90d", "365d"])
export type ApiKeyExpiryPreset = typeof ApiKeyExpiryPresetSchema.Type

export const API_KEY_EXPIRY_PRESETS: ReadonlyArray<{
  readonly value: ApiKeyExpiryPreset
  readonly label: string
  readonly days: number | null
}> = [
  { value: "never", label: "Never", days: null },
  { value: "30d", label: "30 days", days: 30 },
  { value: "90d", label: "90 days", days: 90 },
  { value: "365d", label: "1 year", days: 365 }
]

export const computeApiKeyExpiryMs = (
  preset: ApiKeyExpiryPreset,
  nowMs: number = Date.now()
): number | null => {
  const found = API_KEY_EXPIRY_PRESETS.find((p) => p.value === preset)
  if (!found || found.days === null) return null
  return Math.trunc(nowMs) + found.days * 24 * 60 * 60 * 1000
}

export const formatPlanLabel = (plan: AccountPlan): string => {
  if (plan === "enterprise") return "Enterprise"
  if (plan === "pro") return "Pro"
  return "Free / Local"
}

export const formatBillingModelLabel = (plan: AccountPlan): string => {
  if (plan === "enterprise") return "Annual contract"
  if (plan === "pro") return "Pay as you go"
  return "Local $0"
}

export const resolveRateLimitsForPlan = (input: {
  readonly plan: AccountPlan
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly monthSpendUsdMicros?: number | undefined
}): WorkspaceRateLimits => {
  const monthSpend = Math.max(0, Math.trunc(input.monthSpendUsdMicros ?? 0))
  const budget =
    typeof input.monthlyBudgetUsdMicros === "number" &&
    Number.isFinite(input.monthlyBudgetUsdMicros) &&
    input.monthlyBudgetUsdMicros > 0
      ? Math.trunc(input.monthlyBudgetUsdMicros)
      : null

  const tier =
    input.plan === "enterprise"
      ? {
          requestsPerMinute: 5_000,
          inputTokensPerMinute: 10_000_000,
          outputTokensPerMinute: 2_000_000,
          concurrentSandboxes: 50
        }
      : input.plan === "pro"
        ? {
            requestsPerMinute: 1_000,
            inputTokensPerMinute: 2_000_000,
            outputTokensPerMinute: 400_000,
            concurrentSandboxes: 10
          }
        : {
            requestsPerMinute: 60,
            inputTokensPerMinute: 250_000,
            outputTokensPerMinute: 50_000,
            concurrentSandboxes: 1
          }

  return {
    plan: input.plan,
    planLabel: formatPlanLabel(input.plan),
    billingModelLabel: formatBillingModelLabel(input.plan),
    ...tier,
    monthlyBudgetUsdMicros: budget,
    monthSpendUsdMicros: monthSpend,
    alert75Reached: budget !== null && monthSpend >= Math.floor(budget * 0.75),
    alert95Reached: budget !== null && monthSpend >= Math.floor(budget * 0.95)
  }
}

export const formatBillingAddress = (address: BillingAddress | null | undefined): string => {
  if (!address) return ""
  const parts = [
    address.line1.trim(),
    (address.line2 ?? "").trim(),
    [address.city.trim(), (address.state ?? "").trim(), address.postalCode.trim()]
      .filter((part) => part.length > 0)
      .join(" "),
    address.country.trim()
  ].filter((part) => part.length > 0)
  return parts.join(", ")
}

export const grantTypeToBillingLabel = (grantType: string): string => {
  const clean = grantType.trim().toLowerCase()
  if (clean === "stripe_topup") return "Purchased credit"
  if (clean === "promo_redeem") return "Redeemed credit"
  if (clean === "monthly_credit") return "Monthly credit"
  if (clean === "github_starter_100" || clean === "github_starter_50") return "Starter credit"
  if (clean.includes("swarm") || clean.includes("xp") || clean.includes("earn")) return "Earned credit"
  if (clean.includes("team")) return "Team credit"
  return "Credit grant"
}

const escapeCsvCell = (raw: string): string => {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replaceAll('"', '""')}"`
  }
  return raw
}

export const formatBillingHistoryCsv = (rows: ReadonlyArray<BillingHistoryRow>): string => {
  const header = ["Type", "Amount (USD)", "Remaining (USD)", "Expires (UTC)", "Date (UTC)", "Status", "Detail"]
  const lines = [header.join(",")]
  for (const row of rows) {
    const amountUsd = (row.amountUsdMicros / 1_000_000).toFixed(4)
    const remainingUsd =
      row.remainingUsdMicros !== null ? (row.remainingUsdMicros / 1_000_000).toFixed(4) : ""
    const expiresIso = row.expiresAtMs !== null ? new Date(row.expiresAtMs).toISOString() : ""
    const dateIso = new Date(row.createdAtMs).toISOString()
    lines.push(
      [
        row.typeLabel,
        amountUsd,
        remainingUsd,
        expiresIso,
        dateIso,
        row.status,
        row.reason
      ]
        .map((cell) => escapeCsvCell(cell))
        .join(",")
    )
  }
  return `${lines.join("\n")}\n`
}

export const formatUsageSeriesCsv = (
  buckets: ReadonlyArray<{
    readonly bucketStartMs: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
    readonly requests: number
    readonly usdMicros: number
  }>
): string => {
  const header = [
    "Bucket Start (UTC)",
    "Spend (USD)",
    "Total Tokens",
    "Input Tokens",
    "Output Tokens",
    "Cached Tokens",
    "Thinking Tokens",
    "Requests"
  ]
  const lines = [header.join(",")]
  for (const b of buckets) {
    lines.push(
      [
        new Date(b.bucketStartMs).toISOString(),
        (b.usdMicros / 1_000_000).toFixed(6),
        String(b.totalTokens),
        String(b.inputTokens),
        String(b.outputTokens),
        String(b.cachedTokens),
        String(b.reasoningTokens),
        String(b.requests)
      ]
        .map((cell) => escapeCsvCell(cell))
        .join(",")
    )
  }
  return `${lines.join("\n")}\n`
}
