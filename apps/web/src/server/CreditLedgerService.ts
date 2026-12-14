import { Context, Effect, Layer } from "effect"
import {
  type AccountUsageSummarySnapshot,
  computeActiveBalanceFromRecords,
  type CreditLedgerEntrySnapshot,
  type CreditLedgerPage,
  type NetworkUsageSummarySnapshot,
  evaluateGitHubAccountAge,
  formatUsdCredits,
  isStarterGrantType,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  type CreditStatusSnapshot,
  type RawAccountBalanceRecord,
  type RawCreditGrantRecord,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_CREDIT_MICROS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_MAX_CLAIMS,
  teamCreditAccountId,
  type StarterCreditGrantSnapshot
} from "@openagentsinc/shared/credits.ts"
import type { BillingAddress } from "@openagentsinc/shared/billing.ts"
import type { GatewayPromptCacheMode } from "@openagentsinc/shared/mesh.ts"
import type {
  AccountPlan,
  EncryptionTier,
  OfflineSyncPreference
} from "@openagentsinc/shared/mode.ts"
import { normalizeUsageTimeZone } from "@openagentsinc/shared/usage.ts"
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
  const starterClaimsRemaining = 0
  const starterCapReached = true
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
  const eligibleToClaim = false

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
  starterCapReached: true,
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
    const profileByAccount = new Map<string, AccountBillingProfileRecord>()
    const deductedByIdempotencyKey = new Map<string, number>()
    const enforceBalance = opts?.enforceBalance === true
    let ledgerSeq = 0
    const appendLedgerEntry = (entry: Omit<CreditLedgerEntrySnapshot, "entryId"> & { readonly entryId?: string | undefined }) => {
      const hasEntryTokens =
        entry.inputTokens > 0 || entry.outputTokens > 0 || entry.reasoningTokens > 0
      if (entry.amountMicros <= 0 && !hasEntryTokens) return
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
        starterCapReached: true,
        nearestExpiryMs: computed.nearestExpiryMs,
        updatedMs: computed.updatedMs
      }
    }

    const balanceListeners = new Set<CreditBalanceChangeListener>()

    const syncBalance = (accountId: string, nowMs: number) => {
      const prev = balanceByAccount.get(accountId)?.promoMicros ?? 0
      const summary = computeSummary(accountId, nowMs)
      balanceByAccount.set(accountId, {
        promoMicros: summary.balanceUsdMicros,
        promoNearestExpiryMs: summary.nearestExpiryMs,
        updatedMs: nowMs
      })
      if (prev !== summary.balanceUsdMicros) {
        for (const listener of balanceListeners) {
          try {
            listener({
              accountId,
              prevBalanceMicros: prev,
              nextBalanceMicros: summary.balanceUsdMicros,
              nowMs
            })
          } catch {
            // Never fail ledger mutations on listener error
          }
        }
      }
      return summary
    }

    return {
      mode: "memory",
      subscribeBalanceChanges: (listener) => {
        balanceListeners.add(listener)
        return () => {
          balanceListeners.delete(listener)
        }
      },
      enforceBalance,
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

      claimGitHubStarter: ({ accountId, nowMs }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const cleanAccount = accountId.trim()
          return {
            ok: false,
            alreadyClaimedBySelf: false,
            code: "starter_credits_disabled",
            message: "The free starter credits program has ended.",
            status: computeSummary(cleanAccount, now)
          }
        }),

      bumpStarterCreditsTo100: (input) =>
        Effect.succeed({
          dryRun: input?.dryRun === true,
          totalStarterGrants: 0,
          upgradedCount: 0,
          alreadyAtTargetCount: 0,
          totalDeltaMicros: 0,
          upgradedAccounts: []
        }),

      grantCredits: ({
        accountId,
        actorAccountId,
        amountMicros,
        expiresAtMs,
        grantId,
        grantType,
        nowMs,
        reason,
        teamId
      }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const resolvedTeamId = (teamId ?? "").trim() || (parseTeamCreditAccountId(accountId) ?? "")
          const cleanAccount =
            resolvedTeamId.length > 0 ? teamCreditAccountId(resolvedTeamId) : accountId.trim()
          const cleanGrantId = grantId.trim()
          const micros = Number.isFinite(amountMicros) ? Math.trunc(amountMicros) : 0
          const expiry = Number.isFinite(expiresAtMs) ? Math.trunc(expiresAtMs) : 0
          const cleanType = (grantType ?? "").trim() || "manual_grant"
          const cleanReason = (reason ?? "").trim() || cleanType
          if (!cleanAccount || !cleanGrantId || micros <= 0 || expiry <= now) {
            return {
              ok: false,
              alreadyGranted: false,
              grantId: cleanGrantId,
              amountMicros: Math.max(0, micros),
              expiresAtMs: Math.max(0, expiry),
              code: "invalid_grant",
              message: "accountId, grantId, positive amountMicros, and future expiresAtMs are required.",
              status: computeSummary(cleanAccount, now)
            }
          }
          if (isStarterGrantType(cleanType)) {
            return {
              ok: false,
              alreadyGranted: false,
              grantId: cleanGrantId,
              amountMicros: micros,
              expiresAtMs: expiry,
              code: "reserved_grant_type",
              message: "Starter credit grant types are disabled.",
              status: computeSummary(cleanAccount, now)
            }
          }
          const existing = grantsByAccount.get(cleanAccount) ?? []
          if (existing.some((g) => g.grantId === cleanGrantId)) {
            return {
              ok: true,
              alreadyGranted: true,
              grantId: cleanGrantId,
              amountMicros: micros,
              expiresAtMs: expiry,
              status: computeSummary(cleanAccount, now)
            }
          }
          grantsByAccount.set(cleanAccount, [
            ...existing,
            {
              grantId: cleanGrantId,
              accountId: cleanAccount,
              ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
              grantType: cleanType,
              initialMicros: micros,
              remainingMicros: micros,
              grantedAtMs: now,
              expiresAtMs: expiry,
              githubUserId: "",
              githubLogin: "",
              updatedMs: now
            }
          ])
          const status = syncBalance(cleanAccount, now)
          const ledger = ledgerByAccount.get(cleanAccount) ?? []
          ledger.push({
            entryId: `cr_${cleanGrantId}`,
            accountId: cleanAccount,
            teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
            actorAccountId: actorAccountId?.trim() || null,
            kind: "grant",
            deltaMicros: micros,
            amountMicros: micros,
            balanceAfterMicros: status.balanceUsdMicros,
            reason: cleanReason,
            model: null,
            conversationId: null,
            turnId: null,
            grantId: cleanGrantId,
            stopReason: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            createdAtMs: now
          })
          ledgerByAccount.set(cleanAccount, ledger)
          return {
            ok: true,
            alreadyGranted: false,
            grantId: cleanGrantId,
            amountMicros: micros,
            expiresAtMs: expiry,
            status
          }
        }),

      grantTeamCredits: ({
        actorAccountId,
        amountMicros,
        expiresAtMs,
        grantId,
        grantType,
        nowMs,
        reason,
        teamId
      }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const cleanTeamId = teamId.trim()
          const cleanAccount = cleanTeamId.length > 0 ? teamCreditAccountId(cleanTeamId) : ""
          const cleanGrantId = grantId.trim()
          const micros = Number.isFinite(amountMicros) ? Math.trunc(amountMicros) : 0
          const expiry = Number.isFinite(expiresAtMs) ? Math.trunc(expiresAtMs) : 0
          const cleanType = (grantType ?? "").trim() || "team_grant"
          const cleanReason = (reason ?? "").trim() || cleanType
          if (!cleanTeamId || !cleanGrantId || micros <= 0 || expiry <= now) {
            return {
              ok: false,
              alreadyGranted: false,
              teamId: cleanTeamId,
              teamName: null,
              grantId: cleanGrantId,
              amountMicros: Math.max(0, micros),
              expiresAtMs: Math.max(0, expiry),
              code: "invalid_grant",
              message: "teamId, grantId, positive amountMicros, and future expiresAtMs are required.",
              status: computeSummary(cleanAccount, now)
            }
          }
          const existing = grantsByAccount.get(cleanAccount) ?? []
          if (existing.some((g) => g.grantId === cleanGrantId)) {
            return {
              ok: true,
              alreadyGranted: true,
              teamId: cleanTeamId,
              teamName: null,
              grantId: cleanGrantId,
              amountMicros: micros,
              expiresAtMs: expiry,
              status: computeSummary(cleanAccount, now)
            }
          }
          grantsByAccount.set(cleanAccount, [
            ...existing,
            {
              grantId: cleanGrantId,
              accountId: cleanAccount,
              teamId: cleanTeamId,
              grantType: cleanType,
              initialMicros: micros,
              remainingMicros: micros,
              grantedAtMs: now,
              expiresAtMs: expiry,
              githubUserId: "",
              githubLogin: "",
              updatedMs: now
            }
          ])
          const status = syncBalance(cleanAccount, now)
          const ledger = ledgerByAccount.get(cleanAccount) ?? []
          ledger.push({
            entryId: `cr_${cleanGrantId}`,
            accountId: cleanAccount,
            teamId: cleanTeamId,
            actorAccountId: actorAccountId?.trim() || null,
            kind: "grant",
            deltaMicros: micros,
            amountMicros: micros,
            balanceAfterMicros: status.balanceUsdMicros,
            reason: cleanReason,
            model: null,
            conversationId: null,
            turnId: null,
            grantId: cleanGrantId,
            stopReason: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            createdAtMs: now
          })
          ledgerByAccount.set(cleanAccount, ledger)
          return {
            ok: true,
            alreadyGranted: false,
            teamId: cleanTeamId,
            teamName: null,
            grantId: cleanGrantId,
            amountMicros: micros,
            expiresAtMs: expiry,
            status
          }
        }),

      deduct: ({
        accountId,
        actorAccountId,
        amountMicros,
        cachedTokens,
        conversationId,
        idempotencyKey,
        inputTokens,
        model,
        nowMs,
        outputTokens,
        reason,
        reasoningTokens,
        stopReason,
        teamId,
        turnId
      }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const resolvedTeamId = (teamId ?? "").trim() || (parseTeamCreditAccountId(accountId) ?? "")
          const billingAccountId = resolveBillingAccountId(accountId, resolvedTeamId || undefined)
          const cleanIdem = (idempotencyKey ?? "").trim()
          const idemMapKey = cleanIdem.length > 0 ? `${billingAccountId}:${cleanIdem}` : ""
          if (idemMapKey.length > 0 && deductedByIdempotencyKey.has(idemMapKey)) {
            const status = computeSummary(billingAccountId, now)
            return {
              ok: true,
              deductedMicros: 0,
              alreadyDeducted: true,
              balanceUsdMicros: status.balanceUsdMicros,
              nearestExpiryMs: status.nearestExpiryMs
            }
          }
          const cleanActorId =
            actorAccountId?.trim() ||
            (resolvedTeamId.length > 0 && parseTeamCreditAccountId(accountId) === null
              ? accountId.trim()
              : null)
          const requested = Math.max(0, Math.trunc(Number.isFinite(amountMicros) ? amountMicros : 0))
          const list = grantsByAccount.get(billingAccountId) ?? []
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
              billingAccountId,
              list.map((g) => updatedMap.get(g.grantId) ?? g)
            )
          }

          const status = syncBalance(billingAccountId, now)
          const safeInt = (v: number | undefined): number =>
            typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0
          const hasTokens =
            safeInt(inputTokens) > 0 ||
            safeInt(outputTokens) > 0 ||
            safeInt(reasoningTokens) > 0
          if (deducted > 0 || (!enforceBalance && hasTokens)) {
            if (deducted > 0 && idemMapKey.length > 0) {
              deductedByIdempotencyKey.set(idemMapKey, deducted)
            }
            appendLedgerEntry({
              accountId: billingAccountId,
              teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
              actorAccountId: cleanActorId,
              kind: "debit",
              deltaMicros: -deducted,
              amountMicros: deducted,
              balanceAfterMicros: status.balanceUsdMicros,
              reason,
              model: model && model.trim().length > 0 ? model.trim() : null,
              conversationId:
                conversationId && conversationId.trim().length > 0 ? conversationId.trim() : null,
              turnId:
                turnId && turnId.trim().length > 0
                  ? turnId.trim()
                  : cleanIdem.length > 0
                    ? cleanIdem
                    : null,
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
            alreadyDeducted: false,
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

      getUsageSummary: (accountId, nowMs, rawTimeZone) =>
        Effect.sync(() => {
          const cleanAccount = accountId.trim()
          const now = nowMs ?? Date.now()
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
          for (const entry of ledgerByAccount.get(cleanAccount) ?? []) {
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
        }),

      getNetworkUsageSummary: (nowMs, rawTimeZone) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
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
          const activeAccounts = new Set<string>()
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
          for (const [acct, entries] of ledgerByAccount.entries()) {
            for (const entry of entries) {
              if (entry.kind !== "debit") continue
              if (acct.trim().length > 0) activeAccounts.add(acct.trim())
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
          }
          return {
            activeAccounts: activeAccounts.size,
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
        }),

      listGrants: (accountId) =>
        Effect.sync(() =>
          [...(grantsByAccount.get(accountId.trim()) ?? [])].sort(
            (a, b) => b.grantedAtMs - a.grantedAtMs
          )
        ),

      getAccountProfile: (accountId) =>
        Effect.sync(() => profileByAccount.get(accountId.trim()) ?? null),

      updateAccountProfile: (input) =>
        Effect.sync(() => {
          const clean = input.accountId.trim()
          const now = input.updatedMs ?? Date.now()
          const prev = profileByAccount.get(clean)
          const next: AccountBillingProfileRecord = {
            ...(prev ?? { accountId: clean, updatedMs: now }),
            accountId: clean,
            ...(input.email !== undefined ? { email: input.email } : {}),
            ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
            ...(input.billingEmail !== undefined ? { billingEmail: input.billingEmail } : {}),
            ...(input.billingAddress !== undefined
              ? { billingAddress: input.billingAddress }
              : {}),
            ...(input.stripeCustomerId !== undefined
              ? { stripeCustomerId: input.stripeCustomerId }
              : {}),
            ...(input.monthlyBudgetUsdMicros !== undefined
              ? { monthlyBudgetUsdMicros: input.monthlyBudgetUsdMicros }
              : {}),
            ...(input.zdrPreferred !== undefined ? { zdrPreferred: input.zdrPreferred } : {}),
            ...(input.encryptionTier !== undefined
              ? { encryptionTier: input.encryptionTier }
              : {}),
            ...(input.offlineSyncPreference !== undefined
              ? { offlineSyncPreference: input.offlineSyncPreference }
              : {}),
            ...(input.promptCacheMode !== undefined
              ? { promptCacheMode: input.promptCacheMode }
              : {}),
            updatedMs: now
          }
          profileByAccount.set(clean, next)
          return next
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

      claimGitHubStarter: ({ accountId, nowMs }) =>
        convex
          .query<AccountCreditSummary>("accounts:getCreditStatusInternal", {
            accountId,
            maxClaims: maxStarterClaims,
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => emptySummary(accountId, maxStarterClaims)),
            Effect.map((status): ClaimGitHubStarterResult => ({
              ok: false,
              alreadyClaimedBySelf: false,
              code: "starter_credits_disabled",
              message: "The free starter credits program has ended.",
              status: { ...status, starterCapReached: true }
            }))
          ),

      bumpStarterCreditsTo100: (input) =>
        Effect.succeed({
          dryRun: input?.dryRun === true,
          totalStarterGrants: 0,
          upgradedCount: 0,
          alreadyAtTargetCount: 0,
          totalDeltaMicros: 0,
          upgradedAccounts: []
        }),

      grantCredits: ({
        accountId,
        actorAccountId,
        amountMicros,
        expiresAtMs,
        grantId,
        grantType,
        nowMs,
        reason,
        teamId
      }) =>
        convex
          .mutation<GrantCreditsResult>("accounts:grantCreditsInternal", {
            accountId,
            grantId,
            amountMicros: Math.max(0, Math.trunc(amountMicros)),
            expiresAtMs: Math.trunc(expiresAtMs),
            ...(teamId !== undefined ? { teamId } : {}),
            ...(actorAccountId !== undefined ? { actorAccountId } : {}),
            ...(grantType !== undefined ? { grantType } : {}),
            ...(reason !== undefined ? { reason } : {}),
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              ok: false,
              alreadyGranted: false,
              grantId,
              amountMicros: Math.max(0, Math.trunc(amountMicros)),
              expiresAtMs: Math.trunc(expiresAtMs),
              code: "convex_error",
              message: "Failed to persist credit grant.",
              status: {
                accountId,
                balanceUsdMicros: 0,
                starterClaimed: false,
                starterGrant: null,
                starterClaimsUsed: 0,
                starterClaimsCap: maxStarterClaims,
                starterCapReached: true,
                nearestExpiryMs: null,
                updatedMs: nowMs ?? Date.now()
              }
            }))
          ),

      grantTeamCredits: ({
        actorAccountId,
        amountMicros,
        expiresAtMs,
        grantId,
        grantType,
        nowMs,
        reason,
        teamId
      }) =>
        convex
          .mutation<GrantTeamCreditsResult>("accounts:grantTeamCreditsInternal", {
            teamId,
            grantId,
            amountMicros: Math.max(0, Math.trunc(amountMicros)),
            expiresAtMs: Math.trunc(expiresAtMs),
            ...(grantType !== undefined ? { grantType } : {}),
            ...(reason !== undefined ? { reason } : {}),
            ...(actorAccountId !== undefined ? { actorAccountId } : {}),
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              ok: false,
              alreadyGranted: false,
              teamId,
              teamName: null,
              grantId,
              amountMicros: Math.max(0, Math.trunc(amountMicros)),
              expiresAtMs: Math.trunc(expiresAtMs),
              code: "convex_error",
              message: "Failed to persist team credit grant.",
              status: {
                accountId: teamCreditAccountId(teamId),
                balanceUsdMicros: 0,
                starterClaimed: false,
                starterGrant: null,
                starterClaimsUsed: 0,
                starterClaimsCap: maxStarterClaims,
                starterCapReached: true,
                nearestExpiryMs: null,
                updatedMs: nowMs ?? Date.now()
              }
            }))
          ),

      deduct: ({
        accountId,
        actorAccountId,
        amountMicros,
        cachedTokens,
        conversationId,
        idempotencyKey,
        inputTokens,
        model,
        nowMs,
        outputTokens,
        reason,
        reasoningTokens,
        stopReason,
        teamId,
        turnId
      }) => {
        const effectiveTurnId = turnId ?? idempotencyKey
        return convex
          .mutation<DeductCreditsResult>("accounts:deductCreditsInternal", {
            accountId,
            amountMicros: Math.max(0, Math.trunc(amountMicros)),
            reason,
            ...(teamId !== undefined ? { teamId } : {}),
            ...(actorAccountId !== undefined ? { actorAccountId } : {}),
            ...(nowMs !== undefined ? { nowMs } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(conversationId !== undefined ? { conversationId } : {}),
            ...(effectiveTurnId !== undefined ? { turnId: effectiveTurnId } : {}),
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
          )
      },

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

      getUsageSummary: (accountId, nowMs, timeZone) =>
        convex
          .query<AccountUsageSummarySnapshot>("accounts:getUsageSummaryInternal", {
            accountId,
            ...(nowMs !== undefined ? { nowMs } : {}),
            ...(timeZone !== undefined && timeZone.trim().length > 0 ? { timeZone } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayReasoningTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              lifetimeTokens: 0,
              lifetimeInputTokens: 0,
              lifetimeOutputTokens: 0,
              lifetimeCachedTokens: 0,
              lifetimeReasoningTokens: 0,
              lifetimeRequests: 0,
              lifetimeUsdMicros: 0,
              hourlySeries: [],
              dailySeries: []
            }))
          ),

      getNetworkUsageSummary: (nowMs, timeZone) =>
        convex
          .query<NetworkUsageSummarySnapshot>("accounts:getNetworkUsageSummaryInternal", {
            ...(nowMs !== undefined ? { nowMs } : {}),
            ...(timeZone !== undefined && timeZone.trim().length > 0 ? { timeZone } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              activeAccounts: 0,
              todayTokens: 0,
              todayInputTokens: 0,
              todayOutputTokens: 0,
              todayCachedTokens: 0,
              todayReasoningTokens: 0,
              todayUsdMicros: 0,
              monthUsdMicros: 0,
              lifetimeTokens: 0,
              lifetimeInputTokens: 0,
              lifetimeOutputTokens: 0,
              lifetimeCachedTokens: 0,
              lifetimeReasoningTokens: 0,
              lifetimeRequests: 0,
              lifetimeUsdMicros: 0,
              hourlySeries: [],
              dailySeries: []
            }))
          ),

      listGrants: (accountId) =>
        convex
          .query<ReadonlyArray<RawCreditGrantRecord>>("accounts:listCreditGrantsInternal", {
            accountId
          })
          .pipe(Effect.orElseSucceed(() => [])),

      getAccountProfile: (accountId) =>
        convex
          .query<AccountBillingProfileRecord | null>("accounts:getAccountProfileInternal", {
            accountId
          })
          .pipe(Effect.orElseSucceed(() => null)),

      updateAccountProfile: (input) =>
        convex
          .mutation<AccountBillingProfileRecord>(
            "accounts:updateAccountBillingAndPrivacyInternal",
            {
              accountId: input.accountId,
              ...(input.email !== undefined ? { email: input.email } : {}),
              ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
              ...(input.billingEmail !== undefined ? { billingEmail: input.billingEmail } : {}),
              ...(input.billingAddress !== undefined
                ? { billingAddress: input.billingAddress }
                : {}),
              ...(input.stripeCustomerId !== undefined
                ? { stripeCustomerId: input.stripeCustomerId }
                : {}),
              ...(input.monthlyBudgetUsdMicros !== undefined
                ? { monthlyBudgetUsdMicros: input.monthlyBudgetUsdMicros }
                : {}),
              ...(input.zdrPreferred !== undefined ? { zdrPreferred: input.zdrPreferred } : {}),
              ...(input.encryptionTier !== undefined
                ? { encryptionTier: input.encryptionTier }
                : {}),
              ...(input.offlineSyncPreference !== undefined
                ? { offlineSyncPreference: input.offlineSyncPreference }
                : {}),
              ...(input.promptCacheMode !== undefined
                ? { promptCacheMode: input.promptCacheMode }
                : {}),
              ...(input.updatedMs !== undefined ? { updatedMs: input.updatedMs } : {})
            }
          )
          .pipe(
            Effect.orElseSucceed(() => ({
              accountId: input.accountId,
              updatedMs: input.updatedMs ?? Date.now()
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
