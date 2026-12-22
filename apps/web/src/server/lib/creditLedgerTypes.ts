import type { Effect } from "effect"
import type { BillingAddress } from "@openagentsinc/shared/billing.ts"
import {
  evaluateGitHubAccountAge,
  formatUsdCredits,
  HELIUM_DAILY_NETWORK_CAP_MICROS,
  parseTeamCreditAccountId,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_MAX_CLAIMS,
  type AccountUsageSummarySnapshot,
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

export interface AccountCreditSummary {
  readonly accountId: string
  readonly balanceUsdMicros: number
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
  readonly deductedMicros: number
  readonly alreadyDeducted?: boolean | undefined
  readonly balanceUsdMicros: number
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
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined
  readonly stripeCustomerId?: string | undefined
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
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined
  readonly stripeCustomerId?: string | undefined
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly zdrPreferred?: boolean | undefined
  readonly encryptionTier?: EncryptionTier | undefined
  readonly offlineSyncPreference?: OfflineSyncPreference | undefined
  readonly promptCacheMode?: GatewayPromptCacheMode | undefined
  readonly updatedMs?: number | undefined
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
