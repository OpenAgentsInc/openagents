/**
 * Shared OpenAgents v1 USD Credits & Starter Grant Policy.
 *
 * All v1.0 UI and API credit figures are denominated strictly in USD micros
 * (`1 USD = 1_000_000 micros`; `$10.00 = 10_000_000 micros`).
 */
import {
  DEFAULT_IMAGE_GENERATION_MODEL,
  IMAGE_GENERATION_MODELS,
  resolveImageGenerationModel,
  resolveImageSizeTier
} from "./image-generation.ts"
import {
  isRecurringSubscriptionTier,
  normalizeAccountPlan,
  normalizeSubscriptionPlanId,
  RecurringSubscriptionTierSchema,
  SubscriptionPausedReasonSchema,
  SubscriptionPlanIdSchema,
  type AccountPlan,
  type RecurringSubscriptionTier,
  type SubscriptionPausedReason,
  type SubscriptionPlanId
} from "./subscriptionPlans.ts"

export {
  isRecurringSubscriptionTier,
  normalizeSubscriptionPlanId,
  RecurringSubscriptionTierSchema,
  SubscriptionPausedReasonSchema,
  SubscriptionPlanIdSchema,
  type RecurringSubscriptionTier,
  type SubscriptionPausedReason,
  type SubscriptionPlanId
}

export const USD_MICROS_PER_DOLLAR = 1_000_000
/** Sentinel timestamp (`3000-01-01T00:00:00.000Z`) for non-expiring PAYG credits. */
export const PAYG_NEVER_EXPIRES_AT_MS = 32_503_680_000_000 as const
export const SUBSCRIPTION_CYCLE_DAYS = 30 as const
export const SUBSCRIPTION_CYCLE_MS = SUBSCRIPTION_CYCLE_DAYS * 24 * 60 * 60 * 1000

export const SUBSCRIPTION_MONTHLY_GRANT_TYPE = "subscription_monthly" as const
export const SUBSCRIPTION_ROLLOVER_GRANT_TYPE = "subscription_rollover" as const
export const PAYG_TOPUP_GRANT_TYPE = "stripe_topup" as const

export type CreditBucketKind = "promo" | "subscription" | "payg"

export interface SubscriptionPlanSpec {
  readonly id: SubscriptionPlanId
  readonly accountPlan: AccountPlan
  readonly label: string
  readonly monthlyPriceUsd: number
  readonly monthlyPriceMicros: number
  readonly monthlyCreditsUsd: number
  readonly monthlyCreditsMicros: number
  readonly rolloverCapUsd: number
  readonly rolloverCapMicros: number
  readonly bonusBps: number
  readonly includedCloudAgents: number
  readonly cloudAgentRamGb: number
  readonly cloudAgentDiskGb: number
  readonly perSeatFeeMicros: 0
  readonly recurring: boolean
}

export const SUBSCRIPTION_PLANS: Readonly<Record<SubscriptionPlanId, SubscriptionPlanSpec>> = {
  free: {
    id: "free",
    accountPlan: "local",
    label: "Free / Local",
    monthlyPriceUsd: 0,
    monthlyPriceMicros: 0,
    monthlyCreditsUsd: 0,
    monthlyCreditsMicros: 0,
    rolloverCapUsd: 0,
    rolloverCapMicros: 0,
    bonusBps: 0,
    includedCloudAgents: 0,
    cloudAgentRamGb: 0,
    cloudAgentDiskGb: 0,
    perSeatFeeMicros: 0,
    recurring: false
  },
  plus: {
    id: "plus",
    accountPlan: "pro",
    label: "Plus",
    monthlyPriceUsd: 20,
    monthlyPriceMicros: 20_000_000,
    monthlyCreditsUsd: 22,
    monthlyCreditsMicros: 22_000_000,
    rolloverCapUsd: 10,
    rolloverCapMicros: 10_000_000,
    bonusBps: 1_000,
    includedCloudAgents: 1,
    cloudAgentRamGb: 4,
    cloudAgentDiskGb: 25,
    perSeatFeeMicros: 0,
    recurring: true
  },
  super: {
    id: "super",
    accountPlan: "pro",
    label: "Super",
    monthlyPriceUsd: 100,
    monthlyPriceMicros: 100_000_000,
    monthlyCreditsUsd: 110,
    monthlyCreditsMicros: 110_000_000,
    rolloverCapUsd: 50,
    rolloverCapMicros: 50_000_000,
    bonusBps: 1_000,
    includedCloudAgents: 2,
    cloudAgentRamGb: 4,
    cloudAgentDiskGb: 100,
    perSeatFeeMicros: 0,
    recurring: true
  },
  ultra: {
    id: "ultra",
    accountPlan: "pro",
    label: "Ultra",
    monthlyPriceUsd: 200,
    monthlyPriceMicros: 200_000_000,
    monthlyCreditsUsd: 220,
    monthlyCreditsMicros: 220_000_000,
    rolloverCapUsd: 100,
    rolloverCapMicros: 100_000_000,
    bonusBps: 1_000,
    includedCloudAgents: 4,
    cloudAgentRamGb: 8,
    cloudAgentDiskGb: 100,
    perSeatFeeMicros: 0,
    recurring: true
  },
  payg: {
    id: "payg",
    accountPlan: "pro",
    label: "PAYG Credits",
    monthlyPriceUsd: 0,
    monthlyPriceMicros: 0,
    monthlyCreditsUsd: 0,
    monthlyCreditsMicros: 0,
    rolloverCapUsd: 0,
    rolloverCapMicros: 0,
    bonusBps: 0,
    includedCloudAgents: 0,
    cloudAgentRamGb: 0,
    cloudAgentDiskGb: 0,
    perSeatFeeMicros: 0,
    recurring: false
  },
  enterprise: {
    id: "enterprise",
    accountPlan: "enterprise",
    label: "Enterprise",
    monthlyPriceUsd: 0,
    monthlyPriceMicros: 0,
    monthlyCreditsUsd: 0,
    monthlyCreditsMicros: 0,
    rolloverCapUsd: 0,
    rolloverCapMicros: 0,
    bonusBps: 0,
    includedCloudAgents: 16,
    cloudAgentRamGb: 16,
    cloudAgentDiskGb: 250,
    perSeatFeeMicros: 0,
    recurring: false
  }
} as const

export const resolveSubscriptionPlanSpec = (
  planId: SubscriptionPlanId | AccountPlan | string | null | undefined
): SubscriptionPlanSpec => {
  const normalized = normalizeSubscriptionPlanId(planId)
  return SUBSCRIPTION_PLANS[normalized]
}

export const subscriptionPlanToAccountPlan = (
  planId: SubscriptionPlanId | AccountPlan | string | null | undefined
): AccountPlan => normalizeAccountPlan(planId)

export const classifyCreditGrantBucket = (
  grantType: string | null | undefined,
  explicitBucket?: CreditBucketKind | undefined
): CreditBucketKind => {
  if (
    explicitBucket === "promo" ||
    explicitBucket === "subscription" ||
    explicitBucket === "payg"
  ) {
    return explicitBucket
  }
  const clean = (grantType ?? "").trim().toLowerCase()
  if (
    clean === SUBSCRIPTION_MONTHLY_GRANT_TYPE ||
    clean === SUBSCRIPTION_ROLLOVER_GRANT_TYPE ||
    clean === "monthly_credit" ||
    clean.startsWith("subscription_") ||
    clean.startsWith("stripe_sub_")
  ) {
    return "subscription"
  }
  if (
    clean === PAYG_TOPUP_GRANT_TYPE ||
    clean === "payg_credit" ||
    clean === "team_grant" ||
    clean === "manual_grant" ||
    clean.startsWith("payg_") ||
    clean.startsWith("stripe_topup")
  ) {
    return "payg"
  }
  return "promo"
}

export const isNonExpiringGrant = (grant: {
  readonly expiresAtMs: number
  readonly grantType?: string | null | undefined
  readonly bucket?: CreditBucketKind | undefined
}): boolean => {
  if (grant.expiresAtMs >= PAYG_NEVER_EXPIRES_AT_MS) return true
  if (grant.expiresAtMs === 0) {
    return classifyCreditGrantBucket(grant.grantType, grant.bucket) === "payg"
  }
  return false
}
export const HELIUM_FREE_MODEL_ID = "google/gemini-helium" as const
export const HELIUM_DAILY_NETWORK_CAP_DOLLARS = 1000
export const HELIUM_DAILY_NETWORK_CAP_MICROS =
  HELIUM_DAILY_NETWORK_CAP_DOLLARS * USD_MICROS_PER_DOLLAR
export const utcDayStartMs = (nowMs: number = Date.now()): number => {
  const d = new Date(nowMs)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}
export const STARTER_CREDIT_DOLLARS = 10
export const STARTER_CREDIT_MICROS = STARTER_CREDIT_DOLLARS * USD_MICROS_PER_DOLLAR
export const STARTER_MAX_CLAIMS = 50
export const STARTER_CREDIT_EXPIRY_DAYS = 30
export const STARTER_CREDIT_EXPIRY_MS = STARTER_CREDIT_EXPIRY_DAYS * 24 * 60 * 60 * 1000
export const STARTER_GITHUB_MIN_AGE_DAYS = 30
export const STARTER_GITHUB_MIN_AGE_MS = STARTER_GITHUB_MIN_AGE_DAYS * 24 * 60 * 60 * 1000
export const STARTER_GRANT_TYPE = "github_starter_10" as const
export const LEGACY_STARTER_GRANT_TYPE = "github_starter_50" as const
export const LEGACY_STARTER_100_GRANT_TYPE = "github_starter_100" as const
export const starterGitHubGrantId = (githubUserId: string): string =>
  `github_starter_10_gh_${githubUserId.trim()}`
export const AGENT_GITHUB_CREDIT_DOLLARS = 5
export const AGENT_GITHUB_CREDIT_MICROS = AGENT_GITHUB_CREDIT_DOLLARS * USD_MICROS_PER_DOLLAR
export const AGENT_GITHUB_CREDIT_EXPIRY_DAYS = 30
export const AGENT_GITHUB_CREDIT_EXPIRY_MS =
  AGENT_GITHUB_CREDIT_EXPIRY_DAYS * 24 * 60 * 60 * 1000
export const AGENT_GITHUB_GRANT_TYPE = "agent_github_onboarding_5" as const
export const agentGitHubGrantId = (githubUserId: string): string =>
  `agent_github_5_gh_${githubUserId.trim()}`
export const LAUNCH_V1_STARTER_DOLLARS = 5
export const LAUNCH_V1_STARTER_MICROS = LAUNCH_V1_STARTER_DOLLARS * USD_MICROS_PER_DOLLAR
export const LAUNCH_V1_STARTER_EXPIRY_DAYS = 90
export const LAUNCH_V1_STARTER_EXPIRY_MS =
  LAUNCH_V1_STARTER_EXPIRY_DAYS * 24 * 60 * 60 * 1000
export const LAUNCH_V1_STARTER_GRANT_TYPE = "launch_v1_starter_5" as const
export type LaunchV1StarterProvider = "google" | "apple" | "github"
export const launchV1StarterGrantId = (
  provider: LaunchV1StarterProvider,
  externalId: string
): string => `launch_v1_starter_5:${provider}:${externalId.trim().toLowerCase()}`
export const TEAM_CREDIT_ACCOUNT_PREFIX = "team:" as const

/**
 * Canonical billing principal ID for a team's shared credit pool (`team:<teamId>`).
 * Strictly disjoint from personal `accountId` values (`wos_*`, `acct_*`, `npub*`).
 */
export const teamCreditAccountId = (teamId: string): string =>
  `${TEAM_CREDIT_ACCOUNT_PREFIX}${teamId.trim()}`

export const isTeamCreditAccountId = (accountId: string | null | undefined): boolean => {
  const clean = (accountId ?? "").trim()
  return (
    clean.startsWith(TEAM_CREDIT_ACCOUNT_PREFIX) &&
    clean.length > TEAM_CREDIT_ACCOUNT_PREFIX.length
  )
}

export const parseTeamCreditAccountId = (accountId: string | null | undefined): string | null => {
  const clean = (accountId ?? "").trim()
  if (!isTeamCreditAccountId(clean)) return null
  const teamId = clean.slice(TEAM_CREDIT_ACCOUNT_PREFIX.length).trim()
  return teamId.length > 0 ? teamId : null
}

/**
 * Resolves the billing principal ID for a request/turn:
 * - When scoped to a team (`teamId` non-empty), bills against `team:<teamId>`.
 * - Otherwise bills against the caller's personal `accountId`.
 */
export const resolveBillingAccountId = (
  accountId: string,
  teamId?: string | null | undefined
): string => {
  const cleanTeam = (teamId ?? "").trim()
  return cleanTeam.length > 0 ? teamCreditAccountId(cleanTeam) : accountId.trim()
}

export const isStarterGrantType = (grantType: string | null | undefined): boolean =>
  grantType === STARTER_GRANT_TYPE

export const MANAGED_CREDITS_PROVIDER_IDS: ReadonlySet<string> = new Set([
  "",
  "managed_openagents_default",
  "managed_credits"
])

export const isManagedProviderAccountId = (
  providerAccountId: string | null | undefined
): boolean => MANAGED_CREDITS_PROVIDER_IDS.has((providerAccountId ?? "").trim())

export const evaluateGitHubAccountAge = (
  createdAtMs: number | null | undefined,
  nowMs: number = Date.now()
): {
  readonly eligible: boolean
  readonly ageDays: number | null
  readonly minAgeDays: number
} => {
  if (typeof createdAtMs !== "number" || !Number.isFinite(createdAtMs) || createdAtMs <= 0) {
    return { eligible: false, ageDays: null, minAgeDays: STARTER_GITHUB_MIN_AGE_DAYS }
  }
  const ageMs = Math.max(0, nowMs - createdAtMs)
  const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000))
  return {
    eligible: ageMs >= STARTER_GITHUB_MIN_AGE_MS,
    ageDays,
    minAgeDays: STARTER_GITHUB_MIN_AGE_DAYS
  }
}

export interface StarterCreditGrantSnapshot {
  readonly grantId: string
  readonly githubUserId: string
  readonly githubLogin: string
  readonly initialMicros: number
  readonly remainingMicros: number
  readonly activeMicros: number
  readonly grantedAtMs: number
  readonly expiresAtMs: number
  readonly expired: boolean
  readonly exhausted: boolean
}

export interface CreditStatusSnapshot {
  readonly accountId: string
  readonly scope?: "personal" | "team" | undefined
  readonly teamId?: string | null | undefined
  readonly teamName?: string | null | undefined
  readonly balanceUsdMicros: number
  readonly balanceFormatted: string
  readonly starterAmountMicros: number
  readonly starterExpiryDays: number
  readonly githubMinAgeDays: number
  readonly starterClaimsUsed: number
  readonly starterClaimsCap: number
  readonly starterClaimsRemaining: number
  readonly starterCapReached: boolean
  readonly starterClaimed: boolean
  readonly eligibleToClaim: boolean
  readonly githubConnected: boolean
  readonly githubLogin: string | null
  readonly githubAlreadyClaimedByOther: boolean
  readonly githubAccountTooNew: boolean
  readonly githubAccountAgeDays: number | null
  readonly starterGrant: StarterCreditGrantSnapshot | null
  readonly nearestExpiryMs: number | null
  readonly updatedMs: number
}

export interface RawCreditGrantRecord {
  readonly grantId: string
  readonly grantType: string
  readonly bucket?: CreditBucketKind | undefined
  readonly subscriptionPlanId?: RecurringSubscriptionTier | undefined
  readonly invoiceId?: string | undefined
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly allowedModels?: ReadonlyArray<string> | undefined
  readonly githubUserId: string
  readonly githubLogin: string
  readonly initialMicros: number
  readonly remainingMicros: number
  readonly grantedAtMs: number
  readonly expiresAtMs: number
  readonly updatedMs: number
}

export interface RawAccountBalanceRecord {
  readonly promoMicros: number
  readonly promoNearestExpiryMs: number | null
  readonly updatedMs: number
}

export const formatUsdCredits = (micros: number): string => {
  const safe = Number.isFinite(micros) && micros > 0 ? micros : 0
  const dollars = safe / USD_MICROS_PER_DOLLAR
  if (dollars > 0 && dollars < 0.01) {
    return "<$0.01"
  }
  return `$${dollars.toFixed(2)}`
}

export const formatCreditExpiryRemaining = (
  expiresAtMs: number | null | undefined,
  nowMs: number = Date.now()
): string | null => {
  if (typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs) || expiresAtMs <= 0) {
    return null
  }
  const diff = expiresAtMs - nowMs
  if (diff <= 0) return "Expired"
  const totalMinutes = Math.ceil(diff / 60_000)
  if (totalMinutes < 60) {
    return `${totalMinutes}m left`
  }
  const totalHours = Math.ceil(diff / 3_600_000)
  if (totalHours < 48) {
    return `${totalHours}h left`
  }
  const days = Math.ceil(diff / 86_400_000)
  return `${days}d left`
}

export const evaluateStarterGrant = (
  grant: RawCreditGrantRecord | null | undefined,
  nowMs: number = Date.now()
): StarterCreditGrantSnapshot | null => {
  if (!grant) return null
  const remaining = Math.max(0, Math.trunc(grant.remainingMicros))
  const neverExpires = isNonExpiringGrant(grant)
  const expired = neverExpires ? false : nowMs >= grant.expiresAtMs
  const activeMicros = expired ? 0 : remaining
  return {
    grantId: grant.grantId,
    githubUserId: grant.githubUserId,
    githubLogin: grant.githubLogin,
    initialMicros: Math.max(0, Math.trunc(grant.initialMicros)),
    remainingMicros: remaining,
    activeMicros,
    grantedAtMs: grant.grantedAtMs,
    expiresAtMs: neverExpires ? PAYG_NEVER_EXPIRES_AT_MS : grant.expiresAtMs,
    expired,
    exhausted: !expired && remaining <= 0
  }
}

export const computeActiveBalanceFromRecords = (input: {
  readonly balance: RawAccountBalanceRecord | null | undefined
  readonly grants: ReadonlyArray<RawCreditGrantRecord>
  readonly nowMs?: number | undefined
}): {
  readonly balanceUsdMicros: number
  readonly nearestExpiryMs: number | null
  readonly starterGrant: StarterCreditGrantSnapshot | null
  readonly updatedMs: number
} => {
  const nowMs = input.nowMs ?? Date.now()
  let activeGrantTotal = 0
  let nearestExpiryMs: number | null = null
  let starterGrant: StarterCreditGrantSnapshot | null = null
  let latestUpdatedMs = input.balance?.updatedMs ?? 0

  for (const grant of input.grants) {
    if (grant.updatedMs > latestUpdatedMs) latestUpdatedMs = grant.updatedMs
    const evaluated = evaluateStarterGrant(grant, nowMs)
    if (isStarterGrantType(grant.grantType) && starterGrant === null && evaluated !== null) {
      starterGrant = evaluated
    }
    if (evaluated !== null && evaluated.activeMicros > 0) {
      activeGrantTotal += evaluated.activeMicros
      if (
        !isNonExpiringGrant(grant) &&
        (nearestExpiryMs === null || evaluated.expiresAtMs < nearestExpiryMs)
      ) {
        nearestExpiryMs = evaluated.expiresAtMs
      }
    }
  }

  // If no explicit grant rows exist yet, respect any legacy/manual promo balance
  // stored in `accountBalances`, while still enforcing `promoNearestExpiryMs`.
  if (input.grants.length === 0 && input.balance) {
    const expiry = input.balance.promoNearestExpiryMs
    const isExpired = expiry !== null && nowMs >= expiry
    const activePromo = isExpired ? 0 : Math.max(0, Math.trunc(input.balance.promoMicros))
    return {
      balanceUsdMicros: activePromo,
      nearestExpiryMs: expiry,
      starterGrant: null,
      updatedMs: latestUpdatedMs
    }
  }

  // Preserve nearest expiry even if expired so UI can show "Expired" accurately.
  if (nearestExpiryMs === null && starterGrant !== null) {
    nearestExpiryMs = starterGrant.expiresAtMs
  }

  return {
    balanceUsdMicros: activeGrantTotal,
    nearestExpiryMs,
    starterGrant,
    updatedMs: latestUpdatedMs
  }
}

export interface EffectiveCreditsResolution {
  readonly creditsMicros: number
  readonly expiresAtMs: number | null
  readonly balanceExpired: boolean
}

/**
 * Resolves the active USD credit balance across the reactive `accountBalances`
 * document and the server-computed `/api/v1/usage/summary` snapshot.
 *
 * - An unexpired `accountBalances` doc wins so live post-turn deductions update
 *   immediately without waiting for `/api/v1/usage/summary` to refetch.
 * - When `accountBalances.promoNearestExpiryMs` has passed (for example, an
 *   older starter grant expired while a newer grant is still active), fall back
 *   to the non-expired `usageSummary.usdCreditsMicros` rather than falsely
 *   zeroing out active credits.
 */
export const resolveEffectiveCredits = (input: {
  readonly accountBalance: {
    readonly promoMicros: number
    readonly promoNearestExpiryMs: number | null
  } | null
  readonly usageSummary: {
    readonly usdCreditsMicros: number
    readonly creditsExpiresAtMs?: number | null | undefined
  } | null
  readonly nowMs: number
}): EffectiveCreditsResolution => {
  const balance = input.accountBalance
  const usage = input.usageSummary
  const nowMs = input.nowMs

  const balanceExpired =
    balance !== null &&
    balance.promoNearestExpiryMs !== null &&
    nowMs >= balance.promoNearestExpiryMs

  const activeUsageMicros =
    usage !== null
      ? usage.creditsExpiresAtMs == null || nowMs < usage.creditsExpiresAtMs
        ? Math.max(0, Math.trunc(usage.usdCreditsMicros))
        : 0
      : null

  if (balance !== null && !balanceExpired) {
    return {
      creditsMicros: Math.max(0, Math.trunc(balance.promoMicros)),
      expiresAtMs: balance.promoNearestExpiryMs ?? usage?.creditsExpiresAtMs ?? null,
      balanceExpired: false
    }
  }

  if (activeUsageMicros !== null) {
    return {
      creditsMicros: activeUsageMicros,
      expiresAtMs: usage?.creditsExpiresAtMs ?? balance?.promoNearestExpiryMs ?? null,
      balanceExpired
    }
  }

  return {
    creditsMicros: 0,
    expiresAtMs: balance?.promoNearestExpiryMs ?? usage?.creditsExpiresAtMs ?? null,
    balanceExpired
  }
}

interface ModelMicrosRate {
  /** USD micros per 1M input tokens */
  readonly inputPerMillion: number
  /** USD micros per 1M output tokens */
  readonly outputPerMillion: number
  /** USD micros per 1M cached input tokens */
  readonly cachedInputPerMillion: number
}

const DEFAULT_MODEL_RATE: ModelMicrosRate = {
  inputPerMillion: 2_000_000, // $2.00 / 1M input tokens
  outputPerMillion: 8_000_000, // $8.00 / 1M output tokens
  cachedInputPerMillion: 500_000 // $0.50 / 1M cached input tokens
}

const MODEL_RATES: Readonly<Record<string, ModelMicrosRate>> = {
  // Google AI Studio / Gemini Developer API Standard Paid Tier ($/1M in USD micros)
  "google/gemini-4-neon": {
    inputPerMillion: 3_000_000,
    outputPerMillion: 15_000_000,
    cachedInputPerMillion: 150_000
  },
  "gemini-4-neon": {
    inputPerMillion: 3_000_000,
    outputPerMillion: 15_000_000,
    cachedInputPerMillion: 150_000
  },
  "google/gemini-4-carbon": {
    inputPerMillion: 4_000_000,
    outputPerMillion: 20_000_000,
    cachedInputPerMillion: 200_000
  },
  "gemini-4-carbon": {
    inputPerMillion: 4_000_000,
    outputPerMillion: 20_000_000,
    cachedInputPerMillion: 200_000
  },
  "google/gemini-helium": {
    inputPerMillion: 1_500_000,
    outputPerMillion: 7_500_000,
    cachedInputPerMillion: 75_000
  },
  "gemini-helium": {
    inputPerMillion: 1_500_000,
    outputPerMillion: 7_500_000,
    cachedInputPerMillion: 75_000
  },
  "google/gemini-4-argon": {
    inputPerMillion: 1_500_000,
    outputPerMillion: 6_000_000,
    cachedInputPerMillion: 375_000
  },
  // Confidential PQ4A (TEE): slightly above non-TEE pq4a, still below Chutes ($0.029/$0.175) & all major OpenRouter providers
  "openagents/pq4a-confidential": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350
  },
  "pq4a-confidential": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350
  },
  "confidential/pq4a": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350
  },
  "confidential/psionic-qwen4": {
    inputPerMillion: 27_000,
    outputPerMillion: 162_000,
    cachedInputPerMillion: 1_350
  },
  // PQ4A (non-TEE): 10% below OpenRouter's lowest provider (Darkbloom $0.024/$0.144/$0.0012)
  "openagents/pq4a": {
    inputPerMillion: 21_600,
    outputPerMillion: 129_600,
    cachedInputPerMillion: 1_080
  },
  pq4a: {
    inputPerMillion: 21_600,
    outputPerMillion: 129_600,
    cachedInputPerMillion: 1_080
  },
  "psionic-qwen4": {
    inputPerMillion: 21_600,
    outputPerMillion: 129_600,
    cachedInputPerMillion: 1_080
  },
  // Confidential Muse Glimmer 1.5 (Blackwell NVFP4 + DFlash-2 B=16 TEE): $0.03 / $0.18 / $0.0015 per 1M
  "openagents/muse-glimmer-1.5": {
    inputPerMillion: 30_000,
    outputPerMillion: 180_000,
    cachedInputPerMillion: 1_500
  },
  "openagents/muse-glimmer-1.5-confidential": {
    inputPerMillion: 30_000,
    outputPerMillion: 180_000,
    cachedInputPerMillion: 1_500
  },
  "muse-glimmer-1.5": {
    inputPerMillion: 30_000,
    outputPerMillion: 180_000,
    cachedInputPerMillion: 1_500
  },
  "confidential/muse-glimmer-1.5": {
    inputPerMillion: 30_000,
    outputPerMillion: 180_000,
    cachedInputPerMillion: 1_500
  },
  // Inkling 2 Mini: free for launch
  "inkling-2-mini-64k": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0
  },
  "inkling-2-mini-1m": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0
  },
  "inkling-2-mini-base": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0
  },
  "inkling-2-mini": {
    inputPerMillion: 0,
    outputPerMillion: 0,
    cachedInputPerMillion: 0
  },
  "openagents/psionic-deepseek-v41-1214-confidential": {
    inputPerMillion: 95_000,
    outputPerMillion: 380_000,
    cachedInputPerMillion: 1_900
  },
  "psionic-deepseek-v41-1214-confidential": {
    inputPerMillion: 95_000,
    outputPerMillion: 380_000,
    cachedInputPerMillion: 1_900
  },
  "confidential/psionic-deepseek-v41-1214": {
    inputPerMillion: 95_000,
    outputPerMillion: 380_000,
    cachedInputPerMillion: 1_900
  },
  "openagents/psionic-deepseek-v41-1214-maya-confidential": {
    inputPerMillion: 92_000,
    outputPerMillion: 368_000,
    cachedInputPerMillion: 1_840
  },
  "psionic-deepseek-v41-1214-maya-confidential": {
    inputPerMillion: 92_000,
    outputPerMillion: 368_000,
    cachedInputPerMillion: 1_840
  },
  "confidential/psionic-deepseek-v41-1214-maya": {
    inputPerMillion: 92_000,
    outputPerMillion: 368_000,
    cachedInputPerMillion: 1_840
  },
  "openagents/psionic-deepseek-v41-1214": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "psionic-deepseek-v41-1214": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "openagents/psionic-deepseek-v41": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "psionic-deepseek-v41": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "deepseek-v4.1-flash-1214": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "openagents/psionic-deepseek-v41-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "psionic-deepseek-v41-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "openagents/psionic-deepseek-v41-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "psionic-deepseek-v41-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "deepseek-v4.1-flash-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  },
  "benthecarman/deepseek-v4.1-flash-1214-uncensored": {
    inputPerMillion: 90_000,
    outputPerMillion: 360_000,
    cachedInputPerMillion: 1_800
  }
}

/**
 * Standard reference BTC/USD rate ($100,000/BTC) used to project USD-micro
 * billing amounts onto the integer `costMsat` field of `openagents.chat.event.v2`
 * (at $100,000/BTC, 1 USD micro === 1 msat).
 */
export const DEFAULT_USD_PER_BTC_FOR_EVENT_COST = 100_000

export const usdMicrosToCostMsat = (
  usdMicros: number,
  usdPerBtc: number = DEFAULT_USD_PER_BTC_FOR_EVENT_COST
): number => {
  const safeMicros = Math.max(0, Math.trunc(Number.isFinite(usdMicros) ? usdMicros : 0))
  if (safeMicros === 0) return 0
  const safeRate =
    Number.isFinite(usdPerBtc) && usdPerBtc > 0 ? usdPerBtc : DEFAULT_USD_PER_BTC_FOR_EVENT_COST
  return Math.max(1, Math.round((safeMicros * 100_000) / safeRate))
}

/**
 * Computes inference cost in integer USD micros from provider token usage.
 * Uses integer floor so `charge <= price * provider tokens` holds strictly
 * for every single call and across any multi-step sum.
 */
export const computeInferenceCostMicros = (input: {
  readonly model?: string | undefined
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number | undefined
}): number => {
  const safeInput = Math.max(0, Math.trunc(Number.isFinite(input.inputTokens) ? input.inputTokens : 0))
  const safeOutput = Math.max(0, Math.trunc(Number.isFinite(input.outputTokens) ? input.outputTokens : 0))
  const safeCached = Math.min(
    safeInput,
    Math.max(
      0,
      Math.trunc(
        Number.isFinite(input.cachedInputTokens ?? 0) ? (input.cachedInputTokens ?? 0) : 0
      )
    )
  )
  const uncachedInput = Math.max(0, safeInput - safeCached)
  if (safeInput === 0 && safeOutput === 0) return 0

  const normalizedModel = (input.model ?? "").trim().toLowerCase()
  if (normalizedModel.includes("inkling")) return 0
  const rate =
    MODEL_RATES[normalizedModel] ??
    (normalizedModel.startsWith("openagents/")
      ? MODEL_RATES[normalizedModel.slice("openagents/".length)]
      : MODEL_RATES[`openagents/${normalizedModel}`]) ??
    DEFAULT_MODEL_RATE

  const rawMicros =
    (uncachedInput * rate.inputPerMillion +
      safeCached * rate.cachedInputPerMillion +
      safeOutput * rate.outputPerMillion) /
    1_000_000

  return Math.max(0, Math.floor(rawMicros))
}

export interface CloudTurnUsageSample {
  readonly input: number
  readonly output: number
  readonly cacheRead?: number | undefined
  readonly reasoning?: number | undefined
}

export interface CloudTurnCostBreakdown {
  readonly costMicros: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly hadUsageEvents: boolean
}

export const computeCloudTurnCostBreakdown = (input: {
  readonly model?: string | undefined
  readonly usageEvents?: ReadonlyArray<CloudTurnUsageSample> | undefined
  readonly completionText?: string | undefined
  readonly streamedTextChars?: number | undefined
  readonly userPromptChars?: number | undefined
  readonly isCancelled?: boolean | undefined
}): CloudTurnCostBreakdown => {
  let sumInput = 0
  let sumOutput = 0
  let sumCacheRead = 0
  let sumReasoning = 0
  let stepCostSum = 0
  let hadUsageEvents = false

  for (const u of input.usageEvents ?? []) {
    const inp = Number.isFinite(u.input) && u.input > 0 ? Math.trunc(u.input) : 0
    const out = Number.isFinite(u.output) && u.output > 0 ? Math.trunc(u.output) : 0
    const cached =
      typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) && u.cacheRead > 0
        ? Math.min(inp, Math.trunc(u.cacheRead))
        : 0
    const reasoning =
      typeof u.reasoning === "number" && Number.isFinite(u.reasoning) && u.reasoning > 0
        ? Math.trunc(u.reasoning)
        : 0
    if (inp > 0 || out > 0 || reasoning > 0) {
      hadUsageEvents = true
      sumInput += inp
      sumOutput += out
      sumCacheRead += cached
      sumReasoning += reasoning
      stepCostSum += computeInferenceCostMicros({
        model: input.model,
        inputTokens: inp,
        outputTokens: out + reasoning,
        cachedInputTokens: cached
      })
    }
  }

  const reportedOutput = sumOutput + sumReasoning
  const trimmedCompletion = (input.completionText ?? "").trim()
  const completionChars = Math.max(
    trimmedCompletion.length,
    Math.max(0, Math.trunc(input.streamedTextChars ?? 0))
  )
  const estimatedOutputFromText =
    completionChars > 0 ? Math.max(1, Math.ceil(completionChars / 4)) : 0

  if (hadUsageEvents && sumInput > 0) {
    return {
      costMicros: stepCostSum,
      inputTokens: sumInput,
      outputTokens: sumOutput,
      cachedTokens: sumCacheRead,
      reasoningTokens: sumReasoning,
      hadUsageEvents: true
    }
  }

  if (input.isCancelled && sumInput === 0 && reportedOutput === 0 && completionChars === 0) {
    return {
      costMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      hadUsageEvents
    }
  }

  const effectiveOutput = hadUsageEvents
    ? reportedOutput
    : Math.max(reportedOutput, estimatedOutputFromText)
  if (sumInput === 0 && effectiveOutput === 0) {
    return {
      costMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      hadUsageEvents
    }
  }

  const promptTokensEst = Math.ceil(
    Math.max(0, Math.trunc(input.userPromptChars ?? 0)) / 4
  )
  const effectiveInput =
    sumInput > 0 ? sumInput : Math.max(128, promptTokensEst + effectiveOutput * 2)

  const costMicros = computeInferenceCostMicros({
    model: input.model,
    inputTokens: effectiveInput,
    outputTokens: effectiveOutput,
    cachedInputTokens: sumInput > 0 ? sumCacheRead : 0
  })

  return {
    costMicros,
    inputTokens: effectiveInput,
    outputTokens: hadUsageEvents ? sumOutput : effectiveOutput,
    cachedTokens: sumInput > 0 ? sumCacheRead : 0,
    reasoningTokens: sumReasoning,
    hadUsageEvents
  }
}

export const computeCloudTurnCostMicros = (input: {
  readonly model?: string | undefined
  readonly usageEvents?: ReadonlyArray<CloudTurnUsageSample> | undefined
  readonly completionText?: string | undefined
  readonly streamedTextChars?: number | undefined
  readonly userPromptChars?: number | undefined
  readonly isCancelled?: boolean | undefined
}): number => computeCloudTurnCostBreakdown(input).costMicros

export interface CreditLedgerEntrySnapshot {
  readonly entryId: string
  readonly accountId: string
  readonly teamId?: string | null | undefined
  readonly actorAccountId?: string | null | undefined
  readonly kind: "grant" | "debit"
  readonly deltaMicros: number
  readonly amountMicros: number
  readonly balanceAfterMicros: number
  readonly reason: string
  readonly model: string | null
  readonly conversationId: string | null
  readonly turnId: string | null
  readonly grantId: string | null
  readonly stopReason: string | null
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly createdAtMs: number
}

export interface CreditLedgerPage {
  readonly accountId: string
  readonly entries: ReadonlyArray<CreditLedgerEntrySnapshot>
  readonly hasMore: boolean
  readonly nextBeforeMs: number | null
}

export interface UsageTimeBucketSnapshot {
  readonly bucketStartMs: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly requests: number
  readonly usdMicros: number
}

export interface AccountUsageSummarySnapshot {
  readonly todayTokens: number
  readonly todayInputTokens: number
  readonly todayOutputTokens: number
  readonly todayCachedTokens: number
  readonly todayReasoningTokens?: number | undefined
  readonly todayUsdMicros: number
  readonly monthUsdMicros: number
  readonly lifetimeTokens?: number | undefined
  readonly lifetimeInputTokens?: number | undefined
  readonly lifetimeOutputTokens?: number | undefined
  readonly lifetimeCachedTokens?: number | undefined
  readonly lifetimeReasoningTokens?: number | undefined
  readonly lifetimeRequests?: number | undefined
  readonly lifetimeUsdMicros?: number | undefined
  readonly hourlySeries?: ReadonlyArray<UsageTimeBucketSnapshot> | undefined
  readonly dailySeries?: ReadonlyArray<UsageTimeBucketSnapshot> | undefined
}

export interface NetworkUsageSummarySnapshot extends AccountUsageSummarySnapshot {
  readonly activeAccounts: number
}

export interface ImageModelRateMicros {
  /** Optional 512px per-image cost in integer USD micros (`1 USD = 1_000_000`). */
  readonly perImage512?: number | undefined
  /** Default (1K) per-image cost in integer USD micros (`1 USD = 1_000_000`). */
  readonly perImage: number
  /** Optional 2K per-image cost in integer USD micros. */
  readonly perImage2k?: number | undefined
  /** Optional 4K / high-resolution per-image cost in integer USD micros. */
  readonly perImage4k?: number | undefined
}

export const IMAGE_MODEL_RATES_USD_MICROS: Readonly<Record<string, ImageModelRateMicros>> = (() => {
  const table: Record<string, ImageModelRateMicros> = {}
  for (const spec of IMAGE_GENERATION_MODELS) {
    const rate: ImageModelRateMicros = {
      ...(spec.perImage512Micros !== undefined ? { perImage512: spec.perImage512Micros } : {}),
      perImage: spec.perImageMicros,
      ...(spec.perImage2kMicros !== undefined ? { perImage2k: spec.perImage2kMicros } : {}),
      ...(spec.perImage4kMicros !== undefined ? { perImage4k: spec.perImage4kMicros } : {})
    }
    table[spec.id] = rate
    table[spec.upstreamModel] = rate
    for (const alias of spec.aliases) {
      table[alias] = rate
    }
  }
  return table
})()

export const DEFAULT_IMAGE_GENERATION_RATE_USD_MICROS = 67_000 as const // $0.067 / image (Gemini 3.1 Flash Image 1K)

export interface ImagePricingSizeOptions {
  readonly imageSize?: string | null | undefined
  readonly size?: string | null | undefined
  readonly quality?: string | null | undefined
}

export const resolveImageGenerationRateMicros = (
  model?: string | null,
  options?: ImagePricingSizeOptions
): number => {
  const spec =
    resolveImageGenerationModel(model) ??
    resolveImageGenerationModel(DEFAULT_IMAGE_GENERATION_MODEL)
  if (!spec) return DEFAULT_IMAGE_GENERATION_RATE_USD_MICROS
  const tier = resolveImageSizeTier(options)
  if (tier === "4K" && spec.perImage4kMicros !== undefined) {
    return Math.max(0, Math.trunc(spec.perImage4kMicros))
  }
  if (tier === "2K" && spec.perImage2kMicros !== undefined) {
    return Math.max(0, Math.trunc(spec.perImage2kMicros))
  }
  if (tier === "512" && spec.perImage512Micros !== undefined) {
    return Math.max(0, Math.trunc(spec.perImage512Micros))
  }
  return Math.max(0, Math.trunc(spec.perImageMicros))
}

export const resolveImageGenerationReferenceRateMicros = (
  model?: string | null,
  options?: ImagePricingSizeOptions
): number => {
  const spec =
    resolveImageGenerationModel(model) ??
    resolveImageGenerationModel(DEFAULT_IMAGE_GENERATION_MODEL)
  if (!spec) return DEFAULT_IMAGE_GENERATION_RATE_USD_MICROS
  const tier = resolveImageSizeTier(options)
  if (tier === "4K" && spec.referencePerImage4kMicros !== undefined) {
    return Math.max(0, Math.trunc(spec.referencePerImage4kMicros))
  }
  if (tier === "2K" && spec.referencePerImage2kMicros !== undefined) {
    return Math.max(0, Math.trunc(spec.referencePerImage2kMicros))
  }
  if (tier === "512" && spec.referencePerImage512Micros !== undefined) {
    return Math.max(0, Math.trunc(spec.referencePerImage512Micros))
  }
  return Math.max(0, Math.trunc(spec.referencePerImageMicros))
}

/**
 * Deterministic integer USD-micros cost for image generation (`1 USD = 1_000_000 micros`).
 * Fail-closed: non-positive or non-finite image counts cost `0` micros; valid positive counts
 * return `unitRateMicros * Math.trunc(imageCount)` with zero floating-point drift.
 */
export const computeImageGenerationCostMicros = (input: {
  readonly model?: string | null | undefined
  readonly imageCount: number
  readonly imageSize?: string | null | undefined
  readonly size?: string | null | undefined
  readonly quality?: string | null | undefined
}): number => {
  const count = Number.isFinite(input.imageCount) ? Math.max(0, Math.trunc(input.imageCount)) : 0
  if (count <= 0) return 0
  const unitMicros = resolveImageGenerationRateMicros(input.model, {
    imageSize: input.imageSize,
    size: input.size,
    quality: input.quality
  })
  return unitMicros * count
}

/**
 * Pre-flight upper-bound USD-micros cost estimate used for fail-closed balance admission
 * before dispatching an image generation request to an upstream provider.
 */
export const computeImageGenerationMaxCostMicros = (input: {
  readonly model?: string | null | undefined
  readonly n?: number | null | undefined
  readonly imageSize?: string | null | undefined
  readonly size?: string | null | undefined
  readonly quality?: string | null | undefined
}): number => {
  const requestedN =
    input.n !== undefined && input.n !== null && Number.isFinite(input.n)
      ? Math.max(1, Math.trunc(input.n))
      : 1
  return computeImageGenerationCostMicros({
    model: input.model,
    imageCount: requestedN,
    imageSize: input.imageSize,
    size: input.size,
    quality: input.quality
  })
}
