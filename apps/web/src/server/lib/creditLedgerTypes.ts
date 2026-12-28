import type { Effect } from "effect"
import type {
  BillingAddress,
  MemberSpendCapAlert,
  RecurringSubscriptionTier,
  SubscriptionPausedReason,
  SubscriptionPlanId,
  SubscriptionStatus,
  SubscriptionSummary,
  UsageWindowSnapshot
} from "@openagentsinc/shared/billing.ts"
import {
  computeInferenceCostMicros,
  evaluateGitHubAccountAge,
  formatUsdCredits,
  HELIUM_DAILY_NETWORK_CAP_MICROS,
  parseTeamCreditAccountId,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_MAX_CLAIMS,
  utcDayStartMs,
  type AccountUsageSummarySnapshot,
  type CreditBucketKind,
  type CreditLedgerEntrySnapshot,
  type CreditLedgerPage,
  type CreditStatusSnapshot,
  type NetworkUsageSummarySnapshot,
  type RawCreditGrantRecord,
  type StarterCreditGrantSnapshot
} from "@openagentsinc/shared/credits.ts"
import type { GatewayPromptCacheMode } from "@openagentsinc/shared/mesh.ts"
import type {
  AccountPlan,
  EncryptionTier,
  OfflineSyncPreference
} from "@openagentsinc/shared/mode.ts"
import { normalizeUsageTimeZone } from "@openagentsinc/shared/usage.ts"
import { buildChildProcessEnv } from "../ServerEnvConfig.ts"

export const initUsageSeriesWindow = (now: number, rawTimeZone?: string | undefined) => {
  const timeZone = normalizeUsageTimeZone(rawTimeZone)
  const dateFmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  })
  const dateTimeFmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  })
  const pad2 = (n: number) => String(n).padStart(2, "0")
  const partsOf = (ms: number) => {
    let year = 1970,
      month = 1,
      day = 1
    for (const p of dateFmt.formatToParts(ms)) {
      if (p.type === "year") year = Number(p.value)
      else if (p.type === "month") month = Number(p.value)
      else if (p.type === "day") day = Number(p.value)
    }
    return { year, month, day }
  }
  const keyOf = (ms: number) => {
    const p = partsOf(ms)
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
  }
  const offsetAt = (ms: number) => {
    let year = 1970,
      month = 1,
      day = 1,
      hour = 0,
      minute = 0,
      second = 0
    for (const p of dateTimeFmt.formatToParts(ms)) {
      if (p.type === "year") year = Number(p.value)
      else if (p.type === "month") month = Number(p.value)
      else if (p.type === "day") day = Number(p.value)
      else if (p.type === "hour") hour = Number(p.value) % 24
      else if (p.type === "minute") minute = Number(p.value)
      else if (p.type === "second") second = Number(p.value)
    }
    return Date.UTC(year, month - 1, day, hour, minute, second) - ms
  }
  const midnightUtcMs = (y: number, m: number, d: number) => {
    const guess = Date.UTC(y, m - 1, d, 0, 0, 0)
    const off1 = offsetAt(guess)
    const off2 = offsetAt(guess - off1)
    return guess - off2
  }
  const todayP = partsOf(now)
  const todayKey = `${todayP.year}-${pad2(todayP.month)}-${pad2(todayP.day)}`
  const monthPrefix = `${todayP.year}-${pad2(todayP.month)}`
  const HOUR_MS = 3_600_000
  const HOURLY_BUCKETS = 24
  const DAILY_BUCKETS = 90
  const currentHourStartMs = Math.floor(now / HOUR_MS) * HOUR_MS
  const hourlyWindowStartMs = currentHourStartMs - (HOURLY_BUCKETS - 1) * HOUR_MS
  const hourlySeries = Array.from({ length: HOURLY_BUCKETS }, (_, idx) => ({
    bucketStartMs: hourlyWindowStartMs + idx * HOUR_MS,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    requests: 0,
    usdMicros: 0
  }))
  const dailyIndexByKey = new Map<string, number>()
  const dailySeries = Array.from({ length: DAILY_BUCKETS }, (_, idx) => {
    const daysAgo = DAILY_BUCKETS - 1 - idx
    const calDate = new Date(Date.UTC(todayP.year, todayP.month - 1, todayP.day - daysAgo))
    const y = calDate.getUTCFullYear()
    const m = calDate.getUTCMonth() + 1
    const d = calDate.getUTCDate()
    dailyIndexByKey.set(`${y}-${pad2(m)}-${pad2(d)}`, idx)
    return {
      bucketStartMs: midnightUtcMs(y, m, d),
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      requests: 0,
      usdMicros: 0
    }
  })
  return {
    keyOf,
    todayKey,
    monthPrefix,
    HOUR_MS,
    HOURLY_BUCKETS,
    hourlyWindowStartMs,
    hourlySeries,
    dailyIndexByKey,
    dailySeries
  }
}

export const resolveStarterMaxClaims = (
  env: Readonly<Record<string, string | undefined>> = buildChildProcessEnv()
): number => {
  const raw = (env["OA_STARTER_MAX_CLAIMS"] ?? "").trim()
  if (raw.length > 0) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.trunc(parsed)
    }
  }
  return STARTER_MAX_CLAIMS
}

export const resolveHeliumDailyNetworkCapMicros = (
  env: Readonly<Record<string, string | undefined>> = buildChildProcessEnv()
): number => {
  const raw = (env["OA_HELIUM_DAILY_NETWORK_CAP_USD"] ?? "").trim()
  if (raw.length > 0) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed * 1_000_000)
    }
  }
  return HELIUM_DAILY_NETWORK_CAP_MICROS
}

export const isHeliumFreePromoEnabled = (
  env: Readonly<Record<string, string | undefined>> = buildChildProcessEnv()
): boolean => {
  const raw = (env["OA_HELIUM_FREE_PROMO_ENABLED"] ?? "").trim().toLowerCase()
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false
  return true
}

export interface ModelDailyNetworkSpendSnapshot {
  readonly model: string
  readonly dayStartMs: number
  readonly spendUsdMicros: number
  readonly requests: number
}

export interface AccountSubscriptionRecord {
  readonly accountId: string
  readonly planId: SubscriptionPlanId
  readonly status: SubscriptionStatus
  readonly stripeCustomerId: string | null
  readonly stripeSubscriptionId: string | null
  readonly lastPaidInvoiceId: string | null
  readonly rolledOverMicros: number
  readonly keepGoingOnCredits: boolean
  readonly autoTopUpEnabled: boolean
  readonly autoTopUpThresholdMicros: number
  readonly autoTopUpAmountMicros: number
  readonly pausedReason: SubscriptionPausedReason | null
  readonly currentPeriodStartMs: number | null
  readonly currentPeriodEndMs: number | null
  readonly cancelAtPeriodEnd: boolean
  readonly updatedMs: number
}

export interface AutoTopUpTriggerEvent {
  readonly accountId: string
  readonly amountMicros: number
  readonly thresholdMicros: number
  readonly reason: string
  readonly triggeredAtMs: number
}

export interface AccountCreditSummary {
  readonly accountId: string
  readonly balanceUsdMicros: number
  readonly spendableUsdMicros?: number | undefined
  readonly promoRemainingMicros?: number | undefined
  readonly subscriptionRemainingMicros?: number | undefined
  readonly rolledOverMicros?: number | undefined
  readonly paygRemainingMicros?: number | undefined
  readonly subscriptionPlanId?: SubscriptionPlanId | undefined
  readonly subscription?: SubscriptionSummary | undefined
  readonly pausedReason?: SubscriptionPausedReason | null | undefined
  readonly keepGoingOnCredits?: boolean | undefined
  readonly autoTopUpEnabled?: boolean | undefined
  readonly usageWindow?: UsageWindowSnapshot | undefined
  readonly starterClaimed: boolean
  readonly starterGrant: StarterCreditGrantSnapshot | null
  readonly starterClaimsUsed: number
  readonly starterClaimsCap: number
  readonly starterCapReached: boolean
  readonly nearestExpiryMs: number | null
  readonly updatedMs: number
}

export interface GitHubClaimCheck {
  readonly claimed: boolean
  readonly claimedByAccountId: string | null
  readonly githubLogin: string | null
}

export interface ClaimGitHubStarterResult {
  readonly ok: boolean
  readonly alreadyClaimedBySelf: boolean
  readonly code?: string | undefined
  readonly message?: string | undefined
  readonly status: AccountCreditSummary
}

export interface DeductCreditsResult {
  readonly ok: boolean
  readonly status?: number | undefined
  readonly code?: string | undefined
  readonly errorCode?: string | undefined
  readonly message?: string | undefined
  readonly actionableGuidance?: string | undefined
  readonly keepGoingOnCredits?: boolean | undefined
  readonly pausedReason?: SubscriptionPausedReason | null | undefined
  readonly autoTopUpTriggered?: boolean | undefined
  readonly autoTopUpAmountMicros?: number | undefined
  readonly debitedByBucket?: {
    readonly promoMicros: number
    readonly subscriptionMicros: number
    readonly paygMicros: number
  } | undefined
  readonly memberSpendAlerts?: ReadonlyArray<MemberSpendCapAlert> | undefined
  readonly memberMonthSpendUsdMicros?: number | undefined
  readonly memberSpendCapUsdMicros?: number | null | undefined
  readonly deductedMicros: number
  readonly alreadyDeducted?: boolean | undefined
  readonly balanceUsdMicros: number
  readonly spendableUsdMicros?: number | undefined
  readonly nearestExpiryMs: number | null
}

export interface GrantCreditsResult {
  readonly ok: boolean
  readonly alreadyGranted: boolean
  readonly grantId: string
  readonly amountMicros: number
  readonly expiresAtMs: number
  readonly code?: string | undefined
  readonly message?: string | undefined
  readonly status: AccountCreditSummary
}

export interface GrantTeamCreditsResult extends GrantCreditsResult {
  readonly teamId: string
  readonly teamName: string | null
}

export interface BumpStarterCreditsAccountResult {
  readonly accountId: string
  readonly githubLogin: string
  readonly previousInitialMicros: number
  readonly newInitialMicros: number
  readonly previousRemainingMicros: number
  readonly newRemainingMicros: number
  readonly deltaMicros: number
}

export interface BumpStarterCreditsResult {
  readonly dryRun: boolean
  readonly totalStarterGrants: number
  readonly upgradedCount: number
  readonly alreadyAtTargetCount: number
  readonly totalDeltaMicros: number
  readonly upgradedAccounts: ReadonlyArray<BumpStarterCreditsAccountResult>
}

export interface CreditBalanceChangeEvent {
  readonly accountId: string
  readonly prevBalanceMicros: number
  readonly nextBalanceMicros: number
  readonly nowMs: number
}

export type CreditBalanceChangeListener = (event: CreditBalanceChangeEvent) => void

export interface AccountBillingProfileRecord {
  readonly accountId: string
  readonly email?: string | undefined
  readonly displayName?: string | undefined
  readonly plan?: AccountPlan | undefined
  readonly subscriptionPlanId?: SubscriptionPlanId | undefined
  readonly keepGoingOnCredits?: boolean | undefined
  readonly autoTopUpEnabled?: boolean | undefined
  readonly pausedReason?: SubscriptionPausedReason | null | undefined
  readonly memberSpendCapUsdMicros?: number | null | undefined
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined
  readonly stripeCustomerId?: string | undefined
  readonly stripeSubscriptionId?: string | null | undefined
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly zdrPreferred?: boolean | undefined
  readonly encryptionTier?: EncryptionTier | undefined
  readonly offlineSyncPreference?: OfflineSyncPreference | undefined
  readonly promptCacheMode?: GatewayPromptCacheMode | undefined
  readonly updatedMs: number
}

export interface UpdateAccountBillingProfileInput {
  readonly accountId: string
  readonly email?: string | undefined
  readonly displayName?: string | undefined
  readonly plan?: AccountPlan | undefined
  readonly subscriptionPlanId?: SubscriptionPlanId | undefined
  readonly keepGoingOnCredits?: boolean | undefined
  readonly autoTopUpEnabled?: boolean | undefined
  readonly pausedReason?: SubscriptionPausedReason | null | undefined
  readonly memberSpendCapUsdMicros?: number | null | undefined
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined
  readonly stripeCustomerId?: string | undefined
  readonly stripeSubscriptionId?: string | null | undefined
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly zdrPreferred?: boolean | undefined
  readonly encryptionTier?: EncryptionTier | undefined
  readonly offlineSyncPreference?: OfflineSyncPreference | undefined
  readonly promptCacheMode?: GatewayPromptCacheMode | undefined
  readonly updatedMs?: number | undefined
}

export interface ApplySubscriptionWebhookResult {
  readonly ok: boolean
  readonly idempotentReplay: boolean
  readonly eventId: string
  readonly eventType: string
  readonly accountId: string
  readonly planId: SubscriptionPlanId
  readonly rolledOverMicros: number
  readonly grantedMonthlyMicros: number
  readonly newSubscriptionBucketMicros: number
  readonly pausedReason: SubscriptionPausedReason | null
  readonly status: AccountCreditSummary
  readonly code?: string | undefined
  readonly message?: string | undefined
}

export interface CreditLedgerServiceApi {
  readonly mode: "convex" | "memory"
  readonly subscribeBalanceChanges?: (listener: CreditBalanceChangeListener) => () => void
  /** When true, zero/expired credit balances should block managed cloud inference. */
  readonly enforceBalance: boolean
  readonly maxStarterClaims: number
  readonly getAccountSummary: (
    accountId: string,
    nowMs?: number
  ) => Effect.Effect<AccountCreditSummary>
  readonly checkGitHubClaimed: (githubUserId: string) => Effect.Effect<GitHubClaimCheck>
  readonly claimGitHubStarter: (input: {
    readonly accountId: string
    readonly githubUserId: string
    readonly githubLogin: string
    readonly githubCreatedAtMs: number
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ClaimGitHubStarterResult>
  readonly bumpStarterCreditsTo100: (input?: {
    readonly dryRun?: boolean | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<BumpStarterCreditsResult>
  readonly grantCredits?: (input: {
    readonly accountId: string
    readonly grantId: string
    readonly amountMicros: number
    readonly expiresAtMs: number
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly grantType?: string | undefined
    readonly bucket?: CreditBucketKind | undefined
    readonly reason?: string | undefined
    readonly githubUserId?: string | undefined
    readonly githubLogin?: string | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<GrantCreditsResult>
  readonly grantTeamCredits?: (input: {
    readonly teamId: string
    readonly grantId: string
    readonly amountMicros: number
    readonly expiresAtMs: number
    readonly grantType?: string | undefined
    readonly reason?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<GrantTeamCreditsResult>
  readonly deduct: (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly amountMicros: number
    readonly reason: string
    readonly nowMs?: number | undefined
    readonly model?: string | undefined
    readonly conversationId?: string | undefined
    readonly turnId?: string | undefined
    readonly idempotencyKey?: string | undefined
    readonly stopReason?: string | undefined
    readonly inputTokens?: number | undefined
    readonly outputTokens?: number | undefined
    readonly cachedTokens?: number | undefined
    readonly reasoningTokens?: number | undefined
    readonly upstreamCogsMicros?: number | undefined
    readonly revenueKind?: string | undefined
    readonly directPluginSplit?: boolean | undefined
    readonly pylonSwarmSplit?: boolean | undefined
    readonly enforceBalance?: boolean | undefined
    readonly allowPartialDrain?: boolean | undefined
  }) => Effect.Effect<DeductCreditsResult>
  readonly listLedgerEntries: (
    accountId: string,
    opts?: {
      readonly limit?: number | undefined
      readonly beforeMs?: number | undefined
    }
  ) => Effect.Effect<CreditLedgerPage>
  readonly getUsageSummary: (
    accountId: string,
    nowMs?: number,
    timeZone?: string
  ) => Effect.Effect<AccountUsageSummarySnapshot>
  readonly getNetworkUsageSummary?: (
    nowMs?: number,
    timeZone?: string
  ) => Effect.Effect<NetworkUsageSummarySnapshot>
  readonly getModelDailyNetworkSpend?: (
    model: string,
    nowMs?: number
  ) => Effect.Effect<ModelDailyNetworkSpendSnapshot>
  readonly listGrants?: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<RawCreditGrantRecord>>
  readonly getAccountProfile?: (
    accountId: string
  ) => Effect.Effect<AccountBillingProfileRecord | null>
  readonly updateAccountProfile?: (
    input: UpdateAccountBillingProfileInput
  ) => Effect.Effect<AccountBillingProfileRecord>
  readonly getSubscriptionState?: (
    accountId: string,
    nowMs?: number
  ) => Effect.Effect<SubscriptionSummary>
  readonly updateSubscriptionSettings?: (input: {
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly planId?: SubscriptionPlanId | undefined
    readonly keepGoingOnCredits?: boolean | undefined
    readonly autoTopUpEnabled?: boolean | undefined
    readonly autoTopUpThresholdMicros?: number | undefined
    readonly autoTopUpAmountMicros?: number | undefined
    readonly memberSpendCapUsdMicros?: number | null | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SubscriptionSummary>
  readonly applySubscriptionRenewalWebhook?: (input: {
    readonly eventId: string
    readonly invoiceId: string
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly planId: RecurringSubscriptionTier
    readonly stripeCustomerId?: string | undefined
    readonly stripeSubscriptionId?: string | undefined
    readonly keepGoingOnCredits?: boolean | undefined
    readonly currentPeriodStartMs?: number | undefined
    readonly currentPeriodEndMs?: number | undefined
    readonly upstreamCogsMicros?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ApplySubscriptionWebhookResult>
  readonly applySubscriptionStatusWebhook?: (input: {
    readonly eventId: string
    readonly eventType:
      | "checkout.session.completed"
      | "customer.subscription.updated"
      | "customer.subscription.deleted"
      | "invoice.payment_failed"
    readonly accountId: string
    readonly teamId?: string | undefined
    readonly planId?: SubscriptionPlanId | undefined
    readonly stripeCustomerId?: string | undefined
    readonly stripeSubscriptionId?: string | undefined
    readonly pausedReason?: SubscriptionPausedReason | null | undefined
    readonly keepGoingOnCredits?: boolean | undefined
    readonly cancelAtPeriodEnd?: boolean | undefined
    readonly currentPeriodStartMs?: number | undefined
    readonly currentPeriodEndMs?: number | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<ApplySubscriptionWebhookResult>
  readonly listMemberSpendAlerts?: (
    teamId: string
  ) => Effect.Effect<ReadonlyArray<MemberSpendCapAlert>>
  readonly listAutoTopUpTriggers?: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<AutoTopUpTriggerEvent>>
  readonly sumActorMonthlyDebitMicros?: (
    accountId: string,
    actorAccountId: string,
    sinceMs: number
  ) => Effect.Effect<number>
}

export const buildPublicCreditStatus = (input: {
  readonly summary: AccountCreditSummary
  readonly scope?: "personal" | "team" | undefined
  readonly teamId?: string | null | undefined
  readonly teamName?: string | null | undefined
  readonly githubConnected: boolean
  readonly githubLogin: string | null
  readonly githubUserId?: string | null | undefined
  readonly githubCreatedAtMs?: number | null | undefined
  readonly githubClaimCheck?: GitHubClaimCheck | null | undefined
  readonly nowMs?: number | undefined
}): CreditStatusSnapshot => {
  const nowMs = input.nowMs ?? Date.now()
  const starterClaimsCap =
    Number.isFinite(input.summary.starterClaimsCap) && input.summary.starterClaimsCap > 0
      ? Math.trunc(input.summary.starterClaimsCap)
      : STARTER_MAX_CLAIMS
  const starterClaimsUsed = Math.max(0, Math.trunc(input.summary.starterClaimsUsed ?? 0))
  const starterClaimsRemaining = Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    input.summary.starterCapReached || starterClaimsUsed >= starterClaimsCap
  const claimedByOther = Boolean(
    input.githubClaimCheck?.claimed &&
      input.githubClaimCheck.claimedByAccountId &&
      input.githubClaimCheck.claimedByAccountId !== input.summary.accountId
  )
  const ageEval =
    input.githubConnected && input.githubCreatedAtMs != null
      ? evaluateGitHubAccountAge(input.githubCreatedAtMs, nowMs)
      : null
  const githubAccountTooNew = Boolean(
    input.githubConnected &&
      ageEval !== null &&
      !ageEval.eligible
  )
  const eligibleToClaim = Boolean(
    input.githubConnected &&
      !input.summary.starterClaimed &&
      !starterCapReached &&
      !claimedByOther &&
      ageEval !== null &&
      ageEval.eligible
  )

  const parsedTeamId = input.teamId ?? parseTeamCreditAccountId(input.summary.accountId)
  const scope: "personal" | "team" = input.scope ?? (parsedTeamId ? "team" : "personal")

  return {
    accountId: input.summary.accountId,
    scope,
    teamId: parsedTeamId ?? null,
    ...(input.teamName !== undefined ? { teamName: input.teamName } : {}),
    balanceUsdMicros: input.summary.balanceUsdMicros,
    balanceFormatted: formatUsdCredits(input.summary.balanceUsdMicros),
    starterAmountMicros: STARTER_CREDIT_MICROS,
    starterExpiryDays: STARTER_CREDIT_EXPIRY_DAYS,
    githubMinAgeDays: STARTER_GITHUB_MIN_AGE_DAYS,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
    starterClaimed: input.summary.starterClaimed,
    eligibleToClaim,
    githubConnected: input.githubConnected,
    githubLogin:
      input.githubLogin ??
      input.summary.starterGrant?.githubLogin ??
      null,
    githubAlreadyClaimedByOther: claimedByOther,
    githubAccountTooNew,
    githubAccountAgeDays: ageEval?.ageDays ?? null,
    starterGrant: input.summary.starterGrant,
    nearestExpiryMs: input.summary.nearestExpiryMs,
    updatedMs: input.summary.updatedMs
  }
}

export const emptyAccountCreditSummary = (
  accountId: string,
  maxStarterClaims: number = STARTER_MAX_CLAIMS
): AccountCreditSummary => ({
  accountId,
  balanceUsdMicros: 0,
  starterClaimed: false,
  starterGrant: null,
  starterClaimsUsed: 0,
  starterClaimsCap: maxStarterClaims,
  starterCapReached: false,
  nearestExpiryMs: null,
  updatedMs: 0
})

export const aggregateAccountUsageSummaryFromEntries = (
  entries: ReadonlyArray<CreditLedgerEntrySnapshot>,
  nowMs: number,
  rawTimeZone?: string | undefined
): AccountUsageSummarySnapshot => {
  const {
    keyOf,
    todayKey,
    monthPrefix,
    HOUR_MS,
    HOURLY_BUCKETS,
    hourlyWindowStartMs,
    hourlySeries,
    dailyIndexByKey,
    dailySeries
  } = initUsageSeriesWindow(nowMs, rawTimeZone)
  let todayInputTokens = 0
  let todayOutputTokens = 0
  let todayCachedTokens = 0
  let todayReasoningTokens = 0
  let todayUsdMicros = 0
  let monthUsdMicros = 0
  let lifetimeInputTokens = 0
  let lifetimeOutputTokens = 0
  let lifetimeCachedTokens = 0
  let lifetimeReasoningTokens = 0
  let lifetimeRequests = 0
  let lifetimeUsdMicros = 0
  for (const entry of entries) {
    if (entry.kind !== "debit") continue
    const outAndReason = entry.outputTokens + entry.reasoningTokens
    const total = entry.inputTokens + outAndReason
    lifetimeInputTokens += entry.inputTokens
    lifetimeOutputTokens += outAndReason
    lifetimeCachedTokens += entry.cachedTokens
    lifetimeReasoningTokens += entry.reasoningTokens
    lifetimeRequests += 1
    lifetimeUsdMicros += entry.amountMicros
    const hourIdx = Math.floor((entry.createdAtMs - hourlyWindowStartMs) / HOUR_MS)
    if (hourIdx >= 0 && hourIdx < HOURLY_BUCKETS) {
      const b = hourlySeries[hourIdx]!
      b.inputTokens += entry.inputTokens
      b.outputTokens += outAndReason
      b.cachedTokens += entry.cachedTokens
      b.reasoningTokens += entry.reasoningTokens
      b.totalTokens += total
      b.requests += 1
      b.usdMicros += entry.amountMicros
    }
    const rowDayKey = keyOf(entry.createdAtMs)
    const dayIdx = dailyIndexByKey.get(rowDayKey)
    if (dayIdx !== undefined) {
      const b = dailySeries[dayIdx]!
      b.inputTokens += entry.inputTokens
      b.outputTokens += outAndReason
      b.cachedTokens += entry.cachedTokens
      b.reasoningTokens += entry.reasoningTokens
      b.totalTokens += total
      b.requests += 1
      b.usdMicros += entry.amountMicros
    }
    if (rowDayKey.startsWith(monthPrefix)) {
      monthUsdMicros += entry.amountMicros
    }
    if (rowDayKey === todayKey) {
      todayUsdMicros += entry.amountMicros
      todayInputTokens += entry.inputTokens
      todayOutputTokens += outAndReason
      todayCachedTokens += entry.cachedTokens
      todayReasoningTokens += entry.reasoningTokens
    }
  }
  return {
    todayTokens: todayInputTokens + todayOutputTokens,
    todayInputTokens,
    todayOutputTokens,
    todayCachedTokens,
    todayReasoningTokens,
    todayUsdMicros,
    monthUsdMicros,
    lifetimeTokens: lifetimeInputTokens + lifetimeOutputTokens,
    lifetimeInputTokens,
    lifetimeOutputTokens,
    lifetimeCachedTokens,
    lifetimeReasoningTokens,
    lifetimeRequests,
    lifetimeUsdMicros,
    hourlySeries,
    dailySeries
  }
}

export const aggregateNetworkUsageSummaryFromEntries = (
  ledgerByAccount: ReadonlyMap<string, ReadonlyArray<CreditLedgerEntrySnapshot>>,
  nowMs: number,
  rawTimeZone?: string | undefined
): NetworkUsageSummarySnapshot => {
  const activeAccounts = new Set<string>()
  const flattened: Array<CreditLedgerEntrySnapshot> = []
  for (const [acct, entries] of ledgerByAccount.entries()) {
    for (const entry of entries) {
      if (entry.kind !== "debit") continue
      if (acct.trim().length > 0) activeAccounts.add(acct.trim())
      flattened.push(entry)
    }
  }
  const agg = aggregateAccountUsageSummaryFromEntries(flattened, nowMs, rawTimeZone)
  return {
    ...agg,
    activeAccounts: activeAccounts.size
  }
}

export const computeModelDailyNetworkSpendFromEntries = (
  ledgerByAccount: ReadonlyMap<string, ReadonlyArray<CreditLedgerEntrySnapshot>>,
  model: string,
  nowMs: number
): ModelDailyNetworkSpendSnapshot => {
  const dayStartMs = utcDayStartMs(nowMs)
  const cleanModel = model.trim().toLowerCase()
  if (cleanModel.length === 0) {
    return { model: cleanModel, dayStartMs, spendUsdMicros: 0, requests: 0 }
  }
  let spendUsdMicros = 0
  let requests = 0
  for (const entries of ledgerByAccount.values()) {
    for (const entry of entries) {
      if (entry.kind !== "debit") continue
      if (entry.createdAtMs < dayStartMs || entry.createdAtMs >= dayStartMs + 86_400_000) {
        continue
      }
      const rowModel = (entry.model ?? "").trim().toLowerCase()
      if (rowModel !== cleanModel) continue
      requests += 1
      const computed = computeInferenceCostMicros({
        model: rowModel,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens + entry.reasoningTokens,
        cachedInputTokens: entry.cachedTokens
      })
      spendUsdMicros += Math.max(computed, Math.max(0, Math.trunc(entry.amountMicros)))
    }
  }
  return { model: cleanModel, dayStartMs, spendUsdMicros, requests }
}
