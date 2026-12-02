import { Context, Effect, Layer } from "effect"
import {
  type AccountUsageSummarySnapshot,
  computeActiveBalanceFromRecords,
  type CreditLedgerEntrySnapshot,
  type CreditLedgerPage,
  evaluateGitHubAccountAge,
  formatUsdCredits,
  isStarterGrantType,
  type CreditStatusSnapshot,
  type RawAccountBalanceRecord,
  type RawCreditGrantRecord,
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_CREDIT_EXPIRY_MS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_GRANT_TYPE,
  STARTER_MAX_CLAIMS,
  type StarterCreditGrantSnapshot
} from "@openagentsinc/shared/credits.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"

export const resolveStarterMaxClaims = (): number => {
  const raw = (process.env["OA_STARTER_MAX_CLAIMS"] ?? "").trim()
  if (raw.length > 0) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.trunc(parsed)
    }
  }
  return STARTER_MAX_CLAIMS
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
  readonly balanceUsdMicros: number
  readonly nearestExpiryMs: number | null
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

export interface CreditLedgerServiceApi {
  readonly mode: "convex" | "memory"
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
  readonly deduct: (input: {
    readonly accountId: string
    readonly amountMicros: number
    readonly reason: string
    readonly nowMs?: number | undefined
    readonly model?: string | undefined
    readonly conversationId?: string | undefined
    readonly turnId?: string | undefined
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
    nowMs?: number
  ) => Effect.Effect<AccountUsageSummarySnapshot>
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
  const starterClaimsCap =
    Number.isFinite(input.summary.starterClaimsCap) && input.summary.starterClaimsCap > 0
      ? Math.trunc(input.summary.starterClaimsCap)
      : STARTER_MAX_CLAIMS
  const starterClaimsUsed = Math.max(0, Math.trunc(input.summary.starterClaimsUsed ?? 0))
  const starterClaimsRemaining = Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    input.summary.starterCapReached === true || starterClaimsUsed >= starterClaimsCap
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
    !starterCapReached &&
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
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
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

const emptySummary = (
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

export class CreditLedgerService extends Context.Service<
  CreditLedgerService,
  CreditLedgerServiceApi
>()("openagents/CreditLedgerService") {
  static readonly makeMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly initialGrants?: ReadonlyArray<RawCreditGrantRecord> | undefined
  }): CreditLedgerServiceApi => {
    const grantsByAccount = new Map<string, Array<RawCreditGrantRecord>>()
    const grantByGithubUserId = new Map<string, RawCreditGrantRecord>()
    const balanceByAccount = new Map<string, RawAccountBalanceRecord>()
    const ledgerByAccount = new Map<string, Array<CreditLedgerEntrySnapshot>>()
    let ledgerSeq = 0
    const appendLedgerEntry = (entry: Omit<CreditLedgerEntrySnapshot, "entryId"> & { readonly entryId?: string | undefined }) => {
      if (entry.amountMicros <= 0) return
      ledgerSeq += 1
      const list = ledgerByAccount.get(entry.accountId) ?? []
      list.push({
        ...entry,
        entryId:
          entry.entryId && entry.entryId.trim().length > 0
            ? entry.entryId.trim()
            : `${entry.kind}:${entry.accountId}:${entry.turnId || entry.grantId || entry.reason}:${entry.createdAtMs}:${ledgerSeq}`
      })
      ledgerByAccount.set(entry.accountId, list)
    }
    const maxStarterClaims =
      typeof opts?.maxStarterClaims === "number" &&
      Number.isFinite(opts.maxStarterClaims) &&
      opts.maxStarterClaims > 0
        ? Math.trunc(opts.maxStarterClaims)
        : STARTER_MAX_CLAIMS

    for (const seed of opts?.initialGrants ?? []) {
      const existing = grantsByAccount.get(seed.accountId) ?? []
      grantsByAccount.set(seed.accountId, [...existing, seed])
      if (seed.githubUserId.trim().length > 0) {
        grantByGithubUserId.set(seed.githubUserId.trim(), seed)
      }
      const initMicros = Math.max(0, Math.trunc(seed.initialMicros))
      if (initMicros > 0) {
        appendLedgerEntry({
          entryId: `grant:${seed.grantId}`,
          accountId: seed.accountId,
          kind: "grant",
          deltaMicros: initMicros,
          amountMicros: initMicros,
          balanceAfterMicros: Math.max(0, Math.trunc(seed.remainingMicros)),
          reason: seed.grantType,
          model: null,
          conversationId: null,
          turnId: null,
          grantId: seed.grantId,
          stopReason: null,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          reasoningTokens: 0,
          createdAtMs: seed.grantedAtMs
        })
      }
    }

    const countStarterClaims = (): number => {
      let count = 0
      for (const list of grantsByAccount.values()) {
        for (const grant of list) {
          if (isStarterGrantType(grant.grantType)) {
            count += 1
          }
        }
      }
      return count
    }

    const computeSummary = (accountId: string, nowMs: number): AccountCreditSummary => {
      const grants = grantsByAccount.get(accountId) ?? []
      const balance = balanceByAccount.get(accountId) ?? null
      const computed = computeActiveBalanceFromRecords({ balance, grants, nowMs })
      const starterClaimsUsed = countStarterClaims()
      return {
        accountId,
        balanceUsdMicros: computed.balanceUsdMicros,
        starterClaimed: computed.starterGrant !== null,
        starterGrant: computed.starterGrant,
        starterClaimsUsed,
        starterClaimsCap: maxStarterClaims,
        starterCapReached: starterClaimsUsed >= maxStarterClaims,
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
      maxStarterClaims,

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
              message: `A verified GitHub account is required to claim $${STARTER_CREDIT_DOLLARS} of credits.`,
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
              message: `GitHub account @${cleanGhLogin || byGithub.githubLogin} has already claimed its $${STARTER_CREDIT_DOLLARS} credit batch.`,
              status: computeSummary(cleanAccount, now)
            }
          }

          const existingList = grantsByAccount.get(cleanAccount) ?? []
          if (existingList.some((g) => isStarterGrantType(g.grantType))) {
            return {
              ok: true,
              alreadyClaimedBySelf: true,
              status: computeSummary(cleanAccount, now)
            }
          }

          if (countStarterClaims() >= maxStarterClaims) {
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "starter_cap_reached",
              message: `All ${maxStarterClaims} open beta $${STARTER_CREDIT_DOLLARS} starter credit spots have been claimed.`,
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
                  ? `GitHub account @${cleanGhLogin || cleanGhId} is ${ageEval.ageDays} day${ageEval.ageDays === 1 ? "" : "s"} old. Your GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old to claim $${STARTER_CREDIT_DOLLARS} of credits.`
                  : `Your GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old to claim $${STARTER_CREDIT_DOLLARS} of credits.`,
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
          appendLedgerEntry({
            entryId: `grant:${grant.grantId}`,
            accountId: cleanAccount,
            kind: "grant",
            deltaMicros: STARTER_CREDIT_MICROS,
            amountMicros: STARTER_CREDIT_MICROS,
            balanceAfterMicros: status.balanceUsdMicros,
            reason: STARTER_GRANT_TYPE,
            model: null,
            conversationId: null,
            turnId: null,
            grantId: grant.grantId,
            stopReason: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            createdAtMs: now
          })

          return {
            ok: true,
            alreadyClaimedBySelf: false,
            status
          }
        }),

      bumpStarterCreditsTo100: (input) =>
        Effect.sync(() => {
          const now = input?.nowMs ?? Date.now()
          const isDryRun = input?.dryRun === true
          let totalStarterGrants = 0
          let upgradedCount = 0
          let alreadyAtTargetCount = 0
          let totalDeltaMicros = 0
          const upgradedAccounts: Array<BumpStarterCreditsAccountResult> = []

          for (const [accountId, list] of grantsByAccount.entries()) {
            let accountChanged = false
            const nextList = list.map((grant) => {
              if (!isStarterGrantType(grant.grantType)) return grant
              totalStarterGrants += 1
              const prevInitial = Math.max(0, Math.trunc(grant.initialMicros))
              const prevRemaining = Math.max(0, Math.trunc(grant.remainingMicros))
              if (prevInitial >= STARTER_CREDIT_MICROS) {
                alreadyAtTargetCount += 1
                return grant
              }
              const deltaMicros = STARTER_CREDIT_MICROS - prevInitial
              const nextRemaining = prevRemaining + deltaMicros
              upgradedCount += 1
              totalDeltaMicros += deltaMicros
              upgradedAccounts.push({
                accountId,
                githubLogin: grant.githubLogin,
                previousInitialMicros: prevInitial,
                newInitialMicros: STARTER_CREDIT_MICROS,
                previousRemainingMicros: prevRemaining,
                newRemainingMicros: nextRemaining,
                deltaMicros
              })
              if (isDryRun) return grant
              accountChanged = true
              const updated: RawCreditGrantRecord = {
                ...grant,
                grantType: STARTER_GRANT_TYPE,
                initialMicros: STARTER_CREDIT_MICROS,
                remainingMicros: nextRemaining,
                updatedMs: now
              }
              if (grant.githubUserId.trim().length > 0) {
                grantByGithubUserId.set(grant.githubUserId.trim(), updated)
              }
              return updated
            })
            if (accountChanged) {
              grantsByAccount.set(accountId, nextList)
              const status = syncBalance(accountId, now)
              for (const up of upgradedAccounts) {
                if (up.accountId !== accountId) continue
                appendLedgerEntry({
                  entryId: `grant_bump:${accountId}:${STARTER_CREDIT_MICROS}`,
                  accountId,
                  kind: "grant",
                  deltaMicros: up.deltaMicros,
                  amountMicros: up.deltaMicros,
                  balanceAfterMicros: status.balanceUsdMicros,
                  reason: "starter_upgrade_100",
                  model: null,
                  conversationId: null,
                  turnId: null,
                  grantId: `${STARTER_GRANT_TYPE}:${up.githubLogin}`,
                  stopReason: null,
                  inputTokens: 0,
                  outputTokens: 0,
                  cachedTokens: 0,
                  reasoningTokens: 0,
                  createdAtMs: now
                })
              }
            }
          }

          return {
            dryRun: isDryRun,
            totalStarterGrants,
            upgradedCount,
            alreadyAtTargetCount,
            totalDeltaMicros,
            upgradedAccounts
          }
        }),

      deduct: ({
        accountId,
        amountMicros,
        cachedTokens,
        conversationId,
        inputTokens,
        model,
        nowMs,
        outputTokens,
        reason,
        reasoningTokens,
        stopReason,
        turnId
      }) =>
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
          if (deducted > 0) {
            const safeInt = (v: number | undefined): number =>
              typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0
            appendLedgerEntry({
              accountId,
              kind: "debit",
              deltaMicros: -deducted,
              amountMicros: deducted,
              balanceAfterMicros: status.balanceUsdMicros,
              reason,
              model: model && model.trim().length > 0 ? model.trim() : null,
              conversationId:
                conversationId && conversationId.trim().length > 0 ? conversationId.trim() : null,
              turnId: turnId && turnId.trim().length > 0 ? turnId.trim() : null,
              grantId: null,
              stopReason: stopReason && stopReason.trim().length > 0 ? stopReason.trim() : null,
              inputTokens: safeInt(inputTokens),
              outputTokens: safeInt(outputTokens),
              cachedTokens: safeInt(cachedTokens),
              reasoningTokens: safeInt(reasoningTokens),
              createdAtMs: now
            })
          }
          return {
            ok: true,
            deductedMicros: deducted,
            balanceUsdMicros: status.balanceUsdMicros,
            nearestExpiryMs: status.nearestExpiryMs
          }
        }),

      listLedgerEntries: (accountId, listOpts) =>
        Effect.sync(() => {
          const cleanAccount = accountId.trim()
          const pageSize =
            typeof listOpts?.limit === "number" && Number.isFinite(listOpts.limit) && listOpts.limit > 0
              ? Math.min(200, Math.max(1, Math.trunc(listOpts.limit)))
              : 50
          const beforeMs = listOpts?.beforeMs
          const all = [...(ledgerByAccount.get(cleanAccount) ?? [])]
            .filter((e) => beforeMs === undefined || e.createdAtMs < beforeMs)
            .sort((a, b) => b.createdAtMs - a.createdAtMs)
          const hasMore = all.length > pageSize
          const entries = hasMore ? all.slice(0, pageSize) : all
          const nextBeforeMs =
            hasMore && entries.length > 0 ? entries[entries.length - 1]!.createdAtMs : null
          return {
            accountId: cleanAccount,
            entries,
            hasMore,
            nextBeforeMs
          }
        }),

      getUsageSummary: (accountId, nowMs) =>
        Effect.sync(() => {
          const cleanAccount = accountId.trim()
          const now = nowMs ?? Date.now()
          const d = new Date(now)
          const todayStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
          const monthStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
          let todayInputTokens = 0
          let todayOutputTokens = 0
          let todayCachedTokens = 0
          let todayUsdMicros = 0
          let monthUsdMicros = 0
          for (const entry of ledgerByAccount.get(cleanAccount) ?? []) {
            if (entry.kind !== "debit") continue
            if (entry.createdAtMs < monthStartMs) continue
            monthUsdMicros += entry.amountMicros
            if (entry.createdAtMs >= todayStartMs) {
              todayUsdMicros += entry.amountMicros
              todayInputTokens += entry.inputTokens
              todayOutputTokens += entry.outputTokens + entry.reasoningTokens
              todayCachedTokens += entry.cachedTokens
            }
          }
          return {
            todayTokens: todayInputTokens + todayOutputTokens,
            todayInputTokens,
            todayOutputTokens,
            todayCachedTokens,
            todayUsdMicros,
            monthUsdMicros
          }
        })
    }
  }

  static readonly makeConvex = (
    convex: ConvexAdminClientApi,
    opts?: {
      readonly enforceBalance?: boolean | undefined
      readonly maxStarterClaims?: number | undefined
    }
  ): CreditLedgerServiceApi => {
    const maxStarterClaims =
      typeof opts?.maxStarterClaims === "number" &&
      Number.isFinite(opts.maxStarterClaims) &&
      opts.maxStarterClaims > 0
        ? Math.trunc(opts.maxStarterClaims)
        : resolveStarterMaxClaims()
    return {
      mode: "convex",
      enforceBalance: opts?.enforceBalance ?? true,
      maxStarterClaims,

      getAccountSummary: (accountId, nowMs) =>
        convex
          .query<AccountCreditSummary>("accounts:getCreditStatusInternal", {
            accountId,
            maxClaims: maxStarterClaims,
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(Effect.orElseSucceed(() => emptySummary(accountId, maxStarterClaims))),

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
            maxClaims: maxStarterClaims,
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.catch((err) =>
              Effect.succeed<ClaimGitHubStarterResult>({
                ok: false,
                alreadyClaimedBySelf: false,
                code: "claim_failed",
                message: err.message || "Failed to claim starter credits.",
                status: emptySummary(accountId, maxStarterClaims)
              })
            )
          ),

      bumpStarterCreditsTo100: (input) =>
        convex
          .mutation<BumpStarterCreditsResult>("accounts:bumpStarterCreditsTo100Internal", {
            ...(input?.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
            ...(input?.nowMs !== undefined ? { nowMs: input.nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              dryRun: input?.dryRun === true,
              totalStarterGrants: 0,
              upgradedCount: 0,
              alreadyAtTargetCount: 0,
              totalDeltaMicros: 0,
              upgradedAccounts: []
            }))
          ),

      deduct: ({
        accountId,
        amountMicros,
        cachedTokens,
        conversationId,
        inputTokens,
        model,
        nowMs,
        outputTokens,
        reason,
        reasoningTokens,
        stopReason,
        turnId
      }) =>
        convex
          .mutation<DeductCreditsResult>("accounts:deductCreditsInternal", {
            accountId,
            amountMicros: Math.max(0, Math.trunc(amountMicros)),
            reason,
            ...(nowMs !== undefined ? { nowMs } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(conversationId !== undefined ? { conversationId } : {}),
            ...(turnId !== undefined ? { turnId } : {}),
            ...(stopReason !== undefined ? { stopReason } : {}),
            ...(inputTokens !== undefined ? { inputTokens: Math.max(0, Math.trunc(inputTokens)) } : {}),
            ...(outputTokens !== undefined ? { outputTokens: Math.max(0, Math.trunc(outputTokens)) } : {}),
            ...(cachedTokens !== undefined ? { cachedTokens: Math.max(0, Math.trunc(cachedTokens)) } : {}),
            ...(reasoningTokens !== undefined
              ? { reasoningTokens: Math.max(0, Math.trunc(reasoningTokens)) }
              : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              ok: false,
              deductedMicros: 0,
              balanceUsdMicros: 0,
              nearestExpiryMs: null
            }))
          ),

      listLedgerEntries: (accountId, listOpts) =>
        convex
          .query<CreditLedgerPage>("accounts:listCreditLedgerInternal", {
            accountId,
            ...(listOpts?.limit !== undefined ? { limit: listOpts.limit } : {}),
            ...(listOpts?.beforeMs !== undefined ? { beforeMs: listOpts.beforeMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              accountId,
              entries: [],
              hasMore: false,
              nextBeforeMs: null
            }))
          ),

      getUsageSummary: (accountId, nowMs) =>
        convex
          .query<AccountUsageSummarySnapshot>("accounts:getUsageSummaryInternal", {
            accountId,
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0
            }))
          )
    }
  }

  static readonly layerMemory = (opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly initialGrants?: ReadonlyArray<RawCreditGrantRecord> | undefined
  }): Layer.Layer<CreditLedgerService> =>
    Layer.sync(CreditLedgerService, () => CreditLedgerService.makeMemory(opts))

  static readonly layerFromConvexConfig = (
    config: ConvexAdminClientConfig,
    opts?: {
      readonly enforceBalance?: boolean | undefined
      readonly maxStarterClaims?: number | undefined
    }
  ): Layer.Layer<CreditLedgerService> =>
    Layer.sync(CreditLedgerService, () =>
      CreditLedgerService.makeConvex(ConvexAdminClient.make(config), opts)
    )

  static readonly layerFromEnv: Layer.Layer<CreditLedgerService> = Layer.sync(
    CreditLedgerService,
    () => {
      const env = resolveConvexAdminEnv()
      const maxStarterClaims = resolveStarterMaxClaims()
      const explicitEnforce = (process.env["OA_ENFORCE_CREDITS"] ?? "").trim().toLowerCase()
      const enforce =
        explicitEnforce === "0" || explicitEnforce === "false"
          ? false
          : explicitEnforce === "1" || explicitEnforce === "true"
            ? true
            : env !== null
      if (env !== null) {
        return CreditLedgerService.makeConvex(ConvexAdminClient.make(env), {
          enforceBalance: enforce,
          maxStarterClaims
        })
      }
      return CreditLedgerService.makeMemory({ enforceBalance: enforce, maxStarterClaims })
    }
  )
}
