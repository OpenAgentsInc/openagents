/**
 * Shared OpenAgents v1 USD Credits & Starter Grant Policy.
 *
 * All v1.0 UI and API credit figures are denominated strictly in USD micros
 * (`1 USD = 1_000_000 micros`; `$100.00 = 100_000_000 micros`).
 */

export const USD_MICROS_PER_DOLLAR = 1_000_000
export const TRIAL_CREDIT_DOLLARS = 2
export const TRIAL_CREDIT_MICROS = TRIAL_CREDIT_DOLLARS * USD_MICROS_PER_DOLLAR
export const TRIAL_GRANT_TYPE = "signup_trial_2" as const
export const NON_EXPIRING_GRANT_EXPIRES_AT_MS = 0
export const STARTER_CREDIT_DOLLARS = 100
export const STARTER_CREDIT_MICROS = STARTER_CREDIT_DOLLARS * USD_MICROS_PER_DOLLAR
export const STARTER_MAX_CLAIMS = 50
export const STARTER_CREDIT_EXPIRY_DAYS = 3
export const STARTER_CREDIT_EXPIRY_MS = STARTER_CREDIT_EXPIRY_DAYS * 24 * 60 * 60 * 1000
export const STARTER_GITHUB_MIN_AGE_DAYS = 30
export const STARTER_GITHUB_MIN_AGE_MS = STARTER_GITHUB_MIN_AGE_DAYS * 24 * 60 * 60 * 1000
export const STARTER_GRANT_TYPE = "github_starter_100" as const
export const LEGACY_STARTER_GRANT_TYPE = "github_starter_50" as const

export const isStarterGrantType = (grantType: string | null | undefined): boolean =>
  grantType === STARTER_GRANT_TYPE || grantType === LEGACY_STARTER_GRANT_TYPE

export const isTrialGrantType = (grantType: string | null | undefined): boolean =>
  grantType === TRIAL_GRANT_TYPE

/**
 * Only verified WorkOS accounts (Email, Google, or Apple: `wos_*`) are eligible
 * for the automatic $2.00 signup trial. Unlinked Nostr NIP-98 keypairs (`npub_*`)
 * have zero sybil cost to generate and must NEVER receive free hosted trial credits.
 */
export const isEligibleForSignupTrial = (accountId: string | null | undefined): boolean =>
  typeof accountId === "string" && accountId.trim().startsWith("wos_")

export const isNonExpiringGrant = (expiresAtMs: number | null | undefined): boolean =>
  typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs) || expiresAtMs <= 0

export const isGrantExpired = (
  expiresAtMs: number | null | undefined,
  nowMs: number = Date.now()
): boolean => !isNonExpiringGrant(expiresAtMs) && nowMs >= (expiresAtMs as number)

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
  readonly balanceUsdMicros: number
  readonly balanceFormatted: string
  readonly trialAmountMicros: number
  readonly trialGranted: boolean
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
  readonly accountId: string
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
  const expired = isGrantExpired(grant.expiresAtMs, nowMs)
  const activeMicros = expired ? 0 : remaining
  return {
    grantId: grant.grantId,
    githubUserId: grant.githubUserId,
    githubLogin: grant.githubLogin,
    initialMicros: Math.max(0, Math.trunc(grant.initialMicros)),
    remainingMicros: remaining,
    activeMicros,
    grantedAtMs: grant.grantedAtMs,
    expiresAtMs: grant.expiresAtMs,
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
  readonly trialGranted: boolean
  readonly updatedMs: number
} => {
  const nowMs = input.nowMs ?? Date.now()
  let activeGrantTotal = 0
  let nearestExpiryMs: number | null = null
  let starterGrant: StarterCreditGrantSnapshot | null = null
  let trialGranted = false
  let latestUpdatedMs = input.balance?.updatedMs ?? 0

  for (const grant of input.grants) {
    if (grant.updatedMs > latestUpdatedMs) latestUpdatedMs = grant.updatedMs
    if (isTrialGrantType(grant.grantType)) {
      trialGranted = true
    }
    const evaluated = evaluateStarterGrant(grant, nowMs)
    if (isStarterGrantType(grant.grantType) && starterGrant === null && evaluated !== null) {
      starterGrant = evaluated
    }
    if (evaluated !== null && evaluated.activeMicros > 0) {
      activeGrantTotal += evaluated.activeMicros
      if (
        !isNonExpiringGrant(evaluated.expiresAtMs) &&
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
    const isExpired = expiry !== null && expiry > 0 && nowMs >= expiry
    const activePromo = isExpired ? 0 : Math.max(0, Math.trunc(input.balance.promoMicros))
    return {
      balanceUsdMicros: activePromo,
      nearestExpiryMs: expiry,
      starterGrant: null,
      trialGranted: false,
      updatedMs: latestUpdatedMs
    }
  }

  // Preserve nearest expiry even if expired so UI can show "Expired" accurately,
  // unless an active non-expiring trial balance remains.
  if (nearestExpiryMs === null && starterGrant !== null && !isNonExpiringGrant(starterGrant.expiresAtMs)) {
    nearestExpiryMs = starterGrant.expiresAtMs
  }

  return {
    balanceUsdMicros: activeGrantTotal,
    nearestExpiryMs,
    starterGrant,
    trialGranted,
    updatedMs: latestUpdatedMs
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
  "google/gemini-4-neon": {
    inputPerMillion: 2_500_000,
    outputPerMillion: 10_000_000,
    cachedInputPerMillion: 625_000
  },
  "gemini-4-neon": {
    inputPerMillion: 2_500_000,
    outputPerMillion: 10_000_000,
    cachedInputPerMillion: 625_000
  },
  "google/gemini-4-carbon": {
    inputPerMillion: 3_000_000,
    outputPerMillion: 12_000_000,
    cachedInputPerMillion: 750_000
  },
  "google/gemini-4-hydrogen": {
    inputPerMillion: 1_000_000,
    outputPerMillion: 4_000_000,
    cachedInputPerMillion: 250_000
  },
  "google/gemini-4-argon": {
    inputPerMillion: 1_500_000,
    outputPerMillion: 6_000_000,
    cachedInputPerMillion: 375_000
  },
  "google/gemini-3.8-flash": {
    inputPerMillion: 500_000,
    outputPerMillion: 2_000_000,
    cachedInputPerMillion: 125_000
  }
}

/**
 * Computes inference cost in USD micros from token usage.
 * Always returns a non-negative integer (minimum 1 micro when any token was used).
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
  const rate = MODEL_RATES[normalizedModel] ?? DEFAULT_MODEL_RATE

  const rawMicros =
    (uncachedInput * rate.inputPerMillion +
      safeCached * rate.cachedInputPerMillion +
      safeOutput * rate.outputPerMillion) /
    1_000_000

  return Math.max(1, Math.ceil(rawMicros))
}

export interface CloudTurnUsageSample {
  readonly input: number
  readonly output: number
  readonly cacheRead?: number | undefined
  readonly reasoning?: number | undefined
}

export const computeCloudTurnCostMicros = (input: {
  readonly model?: string | undefined
  readonly usageEvents?: ReadonlyArray<CloudTurnUsageSample> | undefined
  readonly completionText?: string | undefined
  readonly streamedTextChars?: number | undefined
  readonly userPromptChars?: number | undefined
  readonly isCancelled?: boolean | undefined
}): number => {
  let sumInput = 0
  let sumOutput = 0
  let sumCacheRead = 0
  let sumReasoning = 0

  for (const u of input.usageEvents ?? []) {
    if (Number.isFinite(u.input) && u.input > 0) sumInput += Math.trunc(u.input)
    if (Number.isFinite(u.output) && u.output > 0) sumOutput += Math.trunc(u.output)
    if (typeof u.cacheRead === "number" && Number.isFinite(u.cacheRead) && u.cacheRead > 0) {
      sumCacheRead += Math.trunc(u.cacheRead)
    }
    if (typeof u.reasoning === "number" && Number.isFinite(u.reasoning) && u.reasoning > 0) {
      sumReasoning += Math.trunc(u.reasoning)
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

  if (input.isCancelled && sumInput === 0 && reportedOutput === 0 && completionChars === 0) {
    return 0
  }

  const effectiveOutput = Math.max(reportedOutput, estimatedOutputFromText)
  if (sumInput === 0 && effectiveOutput === 0) {
    return 0
  }

  const promptTokensEst = Math.ceil(
    Math.max(0, Math.trunc(input.userPromptChars ?? 0)) / 4
  )
  const effectiveInput =
    sumInput > 0 ? sumInput : Math.max(128, promptTokensEst + effectiveOutput * 2)

  return computeInferenceCostMicros({
    model: input.model,
    inputTokens: effectiveInput,
    outputTokens: effectiveOutput,
    cachedInputTokens: sumInput > 0 ? sumCacheRead : 0
  })
}
