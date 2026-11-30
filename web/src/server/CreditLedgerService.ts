import { Context, Effect, Layer } from "effect"
import {
  computeActiveBalanceFromRecords,
  evaluateGitHubAccountAge,
  formatUsdCredits,
  type CreditStatusSnapshot,
  type RawAccountBalanceRecord,
  type RawCreditGrantRecord,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_CREDIT_EXPIRY_MS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_GRANT_TYPE,
  type StarterCreditGrantSnapshot
} from "../shared/credits.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"

export interface AccountCreditSummary {
  readonly accountId: string
  readonly balanceUsdMicros: number
  readonly starterClaimed: boolean
  readonly starterGrant: StarterCreditGrantSnapshot | null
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
  readonly balanceUsdMicros: number
  readonly nearestExpiryMs: number | null
}

export interface CreditLedgerServiceApi {
  readonly mode: "convex" | "memory"
  /** When true, zero/expired credit balances should block managed cloud inference. */
  readonly enforceBalance: boolean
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
  readonly deduct: (input: {
    readonly accountId: string
    readonly amountMicros: number
    readonly reason: string
    readonly nowMs?: number | undefined
  }) => Effect.Effect<DeductCreditsResult>
}

export const buildPublicCreditStatus = (input: {
  readonly summary: AccountCreditSummary
  readonly githubConnected: boolean
  readonly githubLogin: string | null
  readonly githubUserId?: string | null | undefined
  readonly githubCreatedAtMs?: number | null | undefined
  readonly githubClaimCheck?: GitHubClaimCheck | null | undefined
  readonly nowMs?: number | undefined
}): CreditStatusSnapshot => {
  const nowMs = input.nowMs ?? Date.now()
  const claimedByOther = Boolean(
    input.githubClaimCheck?.claimed &&
      input.githubClaimCheck.claimedByAccountId &&
      input.githubClaimCheck.claimedByAccountId !== input.summary.accountId
  )
  const ageEval =
    input.githubConnected && !input.summary.starterClaimed && input.githubCreatedAtMs != null
      ? evaluateGitHubAccountAge(input.githubCreatedAtMs, nowMs)
      : null
  const githubAccountTooNew = Boolean(
    input.githubConnected &&
      !input.summary.starterClaimed &&
      ageEval !== null &&
      !ageEval.eligible
  )
  const eligibleToClaim =
    !input.summary.starterClaimed &&
    input.githubConnected &&
    !claimedByOther &&
    !githubAccountTooNew

  return {
    accountId: input.summary.accountId,
    balanceUsdMicros: input.summary.balanceUsdMicros,
    balanceFormatted: formatUsdCredits(input.summary.balanceUsdMicros),
    starterAmountMicros: STARTER_CREDIT_MICROS,
    starterExpiryDays: STARTER_CREDIT_EXPIRY_DAYS,
    githubMinAgeDays: STARTER_GITHUB_MIN_AGE_DAYS,
    starterClaimed: input.summary.starterClaimed,
    eligibleToClaim,
    githubConnected: input.githubConnected,
    githubLogin: input.githubLogin ?? input.summary.starterGrant?.githubLogin ?? null,
    githubAlreadyClaimedByOther: claimedByOther,
    githubAccountTooNew,
    githubAccountAgeDays: ageEval?.ageDays ?? null,
    starterGrant: input.summary.starterGrant,
    nearestExpiryMs: input.summary.nearestExpiryMs,
    updatedMs: input.summary.updatedMs
  }
}

const emptySummary = (accountId: string): AccountCreditSummary => ({
  accountId,
  balanceUsdMicros: 0,
  starterClaimed: false,
  starterGrant: null,
  nearestExpiryMs: null,
  updatedMs: 0
})

export class CreditLedgerService extends Context.Service<
  CreditLedgerService,
  CreditLedgerServiceApi
>()("openagents/CreditLedgerService") {
  static readonly makeMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
  }): CreditLedgerServiceApi => {
    const grantsByAccount = new Map<string, Array<RawCreditGrantRecord>>()
    const grantByGithubUserId = new Map<string, RawCreditGrantRecord>()
    const balanceByAccount = new Map<string, RawAccountBalanceRecord>()

    const computeSummary = (accountId: string, nowMs: number): AccountCreditSummary => {
      const grants = grantsByAccount.get(accountId) ?? []
      const balance = balanceByAccount.get(accountId) ?? null
      const computed = computeActiveBalanceFromRecords({ balance, grants, nowMs })
      return {
        accountId,
        balanceUsdMicros: computed.balanceUsdMicros,
        starterClaimed: computed.starterGrant !== null,
        starterGrant: computed.starterGrant,
        nearestExpiryMs: computed.nearestExpiryMs,
        updatedMs: computed.updatedMs
      }
    }

    const syncBalance = (accountId: string, nowMs: number) => {
      const summary = computeSummary(accountId, nowMs)
      balanceByAccount.set(accountId, {
        promoMicros: summary.balanceUsdMicros,
        promoNearestExpiryMs: summary.nearestExpiryMs,
        updatedMs: nowMs
      })
      return summary
    }

    return {
      mode: "memory",
      enforceBalance: opts?.enforceBalance === true,

      getAccountSummary: (accountId, nowMs) =>
        Effect.sync(() => computeSummary(accountId, nowMs ?? Date.now())),

      checkGitHubClaimed: (githubUserId) =>
        Effect.sync(() => {
          const clean = githubUserId.trim()
          if (!clean) {
            return { claimed: false, claimedByAccountId: null, githubLogin: null }
          }
          const existing = grantByGithubUserId.get(clean)
          if (!existing) {
            return { claimed: false, claimedByAccountId: null, githubLogin: null }
          }
          return {
            claimed: true,
            claimedByAccountId: existing.accountId,
            githubLogin: existing.githubLogin
          }
        }),

      claimGitHubStarter: ({ accountId, githubUserId, githubLogin, githubCreatedAtMs, nowMs }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const cleanAccount = accountId.trim()
          const cleanGhId = githubUserId.trim()
          const cleanGhLogin = githubLogin.trim()
          if (!cleanAccount || !cleanGhId) {
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "github_required",
              message: "A verified GitHub account is required to claim $50 of credits.",
              status: computeSummary(cleanAccount, now)
            }
          }

          const byGithub = grantByGithubUserId.get(cleanGhId)
          if (byGithub) {
            if (byGithub.accountId === cleanAccount) {
              return {
                ok: true,
                alreadyClaimedBySelf: true,
                status: computeSummary(cleanAccount, now)
              }
            }
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "github_already_claimed",
              message: `GitHub account @${cleanGhLogin || byGithub.githubLogin} has already claimed its $50 credit batch.`,
              status: computeSummary(cleanAccount, now)
            }
          }

          const existingList = grantsByAccount.get(cleanAccount) ?? []
          if (existingList.some((g) => g.grantType === STARTER_GRANT_TYPE)) {
            return {
              ok: true,
              alreadyClaimedBySelf: true,
              status: computeSummary(cleanAccount, now)
            }
          }

          const ageEval = evaluateGitHubAccountAge(githubCreatedAtMs, now)
          if (!ageEval.eligible) {
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "github_account_too_new",
              message:
                ageEval.ageDays !== null
                  ? `GitHub account @${cleanGhLogin || cleanGhId} is ${ageEval.ageDays} day${ageEval.ageDays === 1 ? "" : "s"} old. Your GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old to claim $50 of credits.`
                  : `Your GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old to claim $50 of credits.`,
              status: computeSummary(cleanAccount, now)
            }
          }

          const grant: RawCreditGrantRecord = {
            grantId: `${STARTER_GRANT_TYPE}:${cleanGhId}`,
            grantType: STARTER_GRANT_TYPE,
            accountId: cleanAccount,
            githubUserId: cleanGhId,
            githubLogin: cleanGhLogin || cleanGhId,
            initialMicros: STARTER_CREDIT_MICROS,
            remainingMicros: STARTER_CREDIT_MICROS,
            grantedAtMs: now,
            expiresAtMs: now + STARTER_CREDIT_EXPIRY_MS,
            updatedMs: now
          }
          grantsByAccount.set(cleanAccount, [...existingList, grant])
          grantByGithubUserId.set(cleanGhId, grant)
          const status = syncBalance(cleanAccount, now)

          return {
            ok: true,
            alreadyClaimedBySelf: false,
            status
          }
        }),

      deduct: ({ accountId, amountMicros, nowMs }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const requested = Math.max(0, Math.trunc(Number.isFinite(amountMicros) ? amountMicros : 0))
          const list = grantsByAccount.get(accountId) ?? []
          const active = list
            .filter((g) => now < g.expiresAtMs && g.remainingMicros > 0)
            .sort((a, b) => a.expiresAtMs - b.expiresAtMs)

          let remainingToTake = requested
          let deducted = 0
          const updatedMap = new Map<string, RawCreditGrantRecord>()

          for (const grant of active) {
            if (remainingToTake <= 0) break
            const take = Math.min(grant.remainingMicros, remainingToTake)
            if (take > 0) {
              updatedMap.set(grant.grantId, {
                ...grant,
                remainingMicros: grant.remainingMicros - take,
                updatedMs: now
              })
              remainingToTake -= take
              deducted += take
            }
          }

          if (updatedMap.size > 0) {
            grantsByAccount.set(
              accountId,
              list.map((g) => updatedMap.get(g.grantId) ?? g)
            )
          }

          const status = syncBalance(accountId, now)
          return {
            ok: true,
            deductedMicros: deducted,
            balanceUsdMicros: status.balanceUsdMicros,
            nearestExpiryMs: status.nearestExpiryMs
          }
        })
    }
  }

  static readonly makeConvex = (
    convex: ConvexAdminClientApi,
    opts?: { readonly enforceBalance?: boolean | undefined }
  ): CreditLedgerServiceApi => ({
    mode: "convex",
    enforceBalance: opts?.enforceBalance ?? true,

    getAccountSummary: (accountId, nowMs) =>
      convex
        .query<AccountCreditSummary>("accounts:getCreditStatusInternal", {
          accountId,
          ...(nowMs !== undefined ? { nowMs } : {})
        })
        .pipe(Effect.orElseSucceed(() => emptySummary(accountId))),

    checkGitHubClaimed: (githubUserId) =>
      convex
        .query<GitHubClaimCheck>("accounts:checkGitHubClaimedInternal", {
          githubUserId
        })
        .pipe(
          Effect.orElseSucceed(() => ({
            claimed: false,
            claimedByAccountId: null,
            githubLogin: null
          }))
        ),

    claimGitHubStarter: ({ accountId, githubUserId, githubLogin, githubCreatedAtMs, nowMs }) =>
      convex
        .mutation<ClaimGitHubStarterResult>("accounts:claimGitHubStarterCreditsInternal", {
          accountId,
          githubUserId,
          githubLogin,
          githubCreatedAtMs,
          ...(nowMs !== undefined ? { nowMs } : {})
        })
        .pipe(
          Effect.catch((err) =>
            Effect.succeed<ClaimGitHubStarterResult>({
              ok: false,
              alreadyClaimedBySelf: false,
              code: "claim_failed",
              message: err.message || "Failed to claim starter credits.",
              status: emptySummary(accountId)
            })
          )
        ),

    deduct: ({ accountId, amountMicros, reason, nowMs }) =>
      convex
        .mutation<DeductCreditsResult>("accounts:deductCreditsInternal", {
          accountId,
          amountMicros: Math.max(0, Math.trunc(amountMicros)),
          reason,
          ...(nowMs !== undefined ? { nowMs } : {})
        })
        .pipe(
          Effect.orElseSucceed(() => ({
            ok: false,
            deductedMicros: 0,
            balanceUsdMicros: 0,
            nearestExpiryMs: null
          }))
        )
  })

  static readonly layerMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
  }): Layer.Layer<CreditLedgerService> =>
    Layer.sync(CreditLedgerService, () => CreditLedgerService.makeMemory(opts))

  static readonly layerFromConvexConfig = (
    config: ConvexAdminClientConfig,
    opts?: { readonly enforceBalance?: boolean | undefined }
  ): Layer.Layer<CreditLedgerService> =>
    Layer.sync(CreditLedgerService, () =>
      CreditLedgerService.makeConvex(ConvexAdminClient.make(config), opts)
    )

  static readonly layerFromEnv: Layer.Layer<CreditLedgerService> = Layer.sync(
    CreditLedgerService,
    () => {
      const env = resolveConvexAdminEnv()
      const explicitEnforce = (process.env["OA_ENFORCE_CREDITS"] ?? "").trim().toLowerCase()
      const enforce =
        explicitEnforce === "0" || explicitEnforce === "false"
          ? false
          : explicitEnforce === "1" || explicitEnforce === "true"
            ? true
            : env !== null
      if (env !== null) {
        return CreditLedgerService.makeConvex(ConvexAdminClient.make(env), {
          enforceBalance: enforce
        })
      }
      return CreditLedgerService.makeMemory({ enforceBalance: enforce })
    }
  )
}
