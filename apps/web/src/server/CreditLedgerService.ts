import { Context, Effect, Layer } from "effect"
import {
  AGENT_GITHUB_GRANT_TYPE,
  type AccountUsageSummarySnapshot,
  computeActiveBalanceFromRecords,
  type CreditLedgerEntrySnapshot,
  type CreditLedgerPage,
  evaluateGitHubAccountAge,
  HELIUM_CREDITS_ALLOWED_MODELS,
  HELIUM_CREDITS_EXPIRY_MS,
  HELIUM_CREDITS_GRANT_TYPE,
  HELIUM_CREDITS_MICROS,
  heliumCreditsGrantId,
  isGrantEligibleForModel,
  isModelScopedGrant,
  type NetworkUsageSummarySnapshot,
  isStarterGrantType,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  resolveGrantAllowedModels,
  type RawAccountBalanceRecord,
  type RawCreditGrantRecord,
  STARTER_MAX_CLAIMS,
  teamCreditAccountId
} from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { normalizeUsageTimeZone } from "@openagentsinc/shared/usage.ts"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"
import {
  buildPublicCreditStatus,
  emptyAccountCreditSummary as emptySummary,
  isHeliumCreditsClaimEnabled,
  resolveHeliumCreditsMaxClaims,
  resolveStarterMaxClaims,
  type AccountBillingProfileRecord,
  type AccountCreditSummary,
  type BumpStarterCreditsAccountResult,
  type BumpStarterCreditsResult,
  type ClaimGitHubStarterResult,
  type CreditBalanceChangeEvent,
  type CreditBalanceChangeListener,
  type CreditLedgerServiceApi,
  type DeductCreditsResult,
  type GitHubClaimCheck,
  type GrantCreditsResult,
  type GrantTeamCreditsResult,
  type UpdateAccountBillingProfileInput
} from "./lib/creditLedgerTypes.ts"

export {
  buildPublicCreditStatus,
  isHeliumCreditsClaimEnabled,
  resolveHeliumCreditsMaxClaims,
  resolveStarterMaxClaims,
  type AccountBillingProfileRecord,
  type AccountCreditSummary,
  type BumpStarterCreditsAccountResult,
  type BumpStarterCreditsResult,
  type ClaimGitHubStarterResult,
  type CreditBalanceChangeEvent,
  type CreditBalanceChangeListener,
  type CreditLedgerServiceApi,
  type DeductCreditsResult,
  type GitHubClaimCheck,
  type GrantCreditsResult,
  type GrantTeamCreditsResult,
  type UpdateAccountBillingProfileInput
}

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

    const countHeliumClaims = (): number => {
      let count = 0
      for (const list of grantsByAccount.values()) {
        for (const grant of list) {
          if (grant.grantType === HELIUM_CREDITS_GRANT_TYPE) {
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
      const heliumCreditsClaimsUsed = countHeliumClaims()
      const heliumSelfClaimed = grants.some((g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE)
      return {
        accountId,
        balanceUsdMicros: computed.balanceUsdMicros,
        starterClaimed: computed.starterGrant !== null,
        starterGrant: computed.starterGrant,
        starterClaimsUsed,
        starterClaimsCap: maxStarterClaims,
        starterCapReached: true,
        heliumCreditsUsdMicros: computed.heliumCreditsUsdMicros,
        heliumCreditsExpiresAtMs: computed.heliumCreditsExpiresAtMs,
        heliumCreditsClaimed: heliumSelfClaimed || computed.heliumGrant !== null,
        heliumGrant: computed.heliumGrant,
        heliumCreditsClaimsUsed,
        heliumCreditsClaimsCap: maxStarterClaims,
        heliumCreditsCapReached: heliumCreditsClaimsUsed >= maxStarterClaims,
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
          } catch (err) {
            recordNonFatalError("CreditLedgerService", err, "balance-listener")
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

      checkGitHubHeliumClaimed: (githubUserId) =>
        Effect.sync(() => {
          const clean = githubUserId.trim()
          if (!clean) {
            return { claimed: false, claimedByAccountId: null, githubLogin: null }
          }
          for (const list of grantsByAccount.values()) {
            const match = list.find(
              (g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE && g.githubUserId === clean
            )
            if (match) {
              return {
                claimed: true,
                claimedByAccountId: match.accountId,
                githubLogin: match.githubLogin
              }
            }
          }
          return { claimed: false, claimedByAccountId: null, githubLogin: null }
        }),

      claimGitHubHeliumCredits: ({
        accountId,
        githubCreatedAtMs,
        githubLogin,
        githubUserId,
        maxClaims,
        nowMs
      }) =>
        Effect.sync(() => {
          const now = nowMs ?? Date.now()
          const cap =
            typeof maxClaims === "number" && Number.isFinite(maxClaims) && maxClaims > 0
              ? Math.trunc(maxClaims)
              : maxStarterClaims
          const cleanAccount = accountId.trim()
          const cleanGhId = githubUserId.trim()
          const cleanGhLogin = githubLogin.trim()
          if (!cleanAccount || !cleanGhId) {
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "invalid_request",
              message: "Authenticated account and verified GitHub identity are required.",
              status: computeSummary(cleanAccount, now)
            }
          }
          const acctGrants = grantsByAccount.get(cleanAccount) ?? []
          if (acctGrants.some((g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE)) {
            return {
              ok: true,
              alreadyClaimedBySelf: true,
              code: "already_claimed",
              message: "Helium Credits have already been claimed on this account.",
              status: computeSummary(cleanAccount, now)
            }
          }
          for (const list of grantsByAccount.values()) {
            if (list.some((g) => g.grantType === HELIUM_CREDITS_GRANT_TYPE && g.githubUserId === cleanGhId)) {
              return {
                ok: false,
                alreadyClaimedBySelf: false,
                code: "github_already_claimed",
                message: "This GitHub account has already claimed Helium Credits.",
                status: computeSummary(cleanAccount, now)
              }
            }
          }
          const ageEval = evaluateGitHubAccountAge(githubCreatedAtMs, now)
          if (!ageEval.eligible) {
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "github_account_too_new",
              message: "GitHub account must be at least 30 days old to claim Helium Credits.",
              status: computeSummary(cleanAccount, now)
            }
          }
          if (countHeliumClaims() >= cap) {
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "helium_credits_cap_reached",
              message: "All self-serve Helium Credits claims have been allocated.",
              status: computeSummary(cleanAccount, now)
            }
          }
          const grantId = heliumCreditsGrantId(cleanGhId)
          const insertedGrant: RawCreditGrantRecord = {
            grantId,
            accountId: cleanAccount,
            grantType: HELIUM_CREDITS_GRANT_TYPE,
            allowedModels: [...HELIUM_CREDITS_ALLOWED_MODELS],
            initialMicros: HELIUM_CREDITS_MICROS,
            remainingMicros: HELIUM_CREDITS_MICROS,
            grantedAtMs: now,
            expiresAtMs: now + HELIUM_CREDITS_EXPIRY_MS,
            githubUserId: cleanGhId,
            githubLogin: cleanGhLogin,
            updatedMs: now
          }
          grantsByAccount.set(cleanAccount, [...acctGrants, insertedGrant])
          const status = syncBalance(cleanAccount, now)
          appendLedgerEntry({
            entryId: `cr_${grantId}`,
            accountId: cleanAccount,
            teamId: null,
            actorAccountId: null,
            kind: "grant",
            deltaMicros: HELIUM_CREDITS_MICROS,
            amountMicros: HELIUM_CREDITS_MICROS,
            balanceAfterMicros: status.balanceUsdMicros,
            reason: `Helium Credits ($50.00 · 3d · Helium only) for @${cleanGhLogin || cleanGhId}`,
            model: null,
            conversationId: null,
            turnId: null,
            grantId,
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
        allowedModels,
        amountMicros,
        expiresAtMs,
        githubLogin,
        githubUserId,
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
          const cleanGithubUserId = (githubUserId ?? "").trim()
          const cleanGithubLogin = (githubLogin ?? "").trim()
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
          for (const [acct, acctGrants] of grantsByAccount.entries()) {
            const matchedGrant = acctGrants.find((g) => g.grantId === cleanGrantId)
            if (matchedGrant) {
              if (acct !== cleanAccount) {
                return {
                  ok: false,
                  alreadyGranted: false,
                  grantId: cleanGrantId,
                  amountMicros: matchedGrant.initialMicros,
                  expiresAtMs: matchedGrant.expiresAtMs,
                  code: "grant_id_conflict",
                  message: `grantId ${cleanGrantId} is already assigned to another account.`,
                  status: computeSummary(cleanAccount, now)
                }
              }
              return {
                ok: true,
                alreadyGranted: true,
                grantId: cleanGrantId,
                amountMicros: matchedGrant.initialMicros,
                expiresAtMs: matchedGrant.expiresAtMs,
                status: computeSummary(cleanAccount, now)
              }
            }
            if (cleanType === AGENT_GITHUB_GRANT_TYPE && cleanGithubUserId.length > 0) {
              const matchedGh = acctGrants.find(
                (g) => g.grantType === AGENT_GITHUB_GRANT_TYPE && g.githubUserId === cleanGithubUserId
              )
              if (matchedGh) {
                if (acct === cleanAccount) {
                  return {
                    ok: true,
                    alreadyGranted: true,
                    grantId: matchedGh.grantId,
                    amountMicros: matchedGh.initialMicros,
                    expiresAtMs: matchedGh.expiresAtMs,
                    status: computeSummary(cleanAccount, now)
                  }
                }
                return {
                  ok: false,
                  alreadyGranted: false,
                  grantId: matchedGh.grantId,
                  amountMicros: 0,
                  expiresAtMs: matchedGh.expiresAtMs,
                  code: "github_already_claimed",
                  message:
                    "This GitHub account has already claimed its $5.00 agent onboarding credit.",
                  status: computeSummary(cleanAccount, now)
                }
              }
            }
          }
          const existing = grantsByAccount.get(cleanAccount) ?? []
          const normalizedAllowedModels = resolveGrantAllowedModels({
            grantType: cleanType,
            allowedModels
          })
          const insertedGrant: RawCreditGrantRecord = {
            grantId: cleanGrantId,
            accountId: cleanAccount,
            ...(resolvedTeamId.length > 0 ? { teamId: resolvedTeamId } : {}),
            ...(normalizedAllowedModels.length > 0
              ? { allowedModels: [...normalizedAllowedModels] }
              : {}),
            grantType: cleanType,
            initialMicros: micros,
            remainingMicros: micros,
            grantedAtMs: now,
            expiresAtMs: expiry,
            githubUserId: cleanGithubUserId,
            githubLogin: cleanGithubLogin,
            updatedMs: now
          }
          grantsByAccount.set(cleanAccount, [...existing, insertedGrant])
          if (cleanGithubUserId.length > 0 && !grantByGithubUserId.has(cleanGithubUserId)) {
            grantByGithubUserId.set(cleanGithubUserId, insertedGrant)
          }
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
            .filter(
              (g) =>
                now < g.expiresAtMs &&
                g.remainingMicros > 0 &&
                isGrantEligibleForModel(g, model)
            )
            .sort((a, b) => {
              const aScoped = isModelScopedGrant(a) ? 0 : 1
              const bScoped = isModelScopedGrant(b) ? 0 : 1
              if (aScoped !== bScoped) return aScoped - bScoped
              return a.expiresAtMs - b.expiresAtMs
            })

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
          if (deducted > 0 || hasTokens) {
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

      checkGitHubHeliumClaimed: (githubUserId) =>
        convex
          .query<GitHubClaimCheck>("accounts:checkGitHubHeliumClaimedInternal", {
            githubUserId
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              claimed: false,
              claimedByAccountId: null,
              githubLogin: null
            }))
          ),

      claimGitHubHeliumCredits: ({
        accountId,
        githubCreatedAtMs,
        githubLogin,
        githubUserId,
        maxClaims,
        nowMs
      }) =>
        convex
          .mutation<ClaimGitHubStarterResult>("accounts:claimGitHubHeliumCreditsInternal", {
            accountId,
            githubUserId,
            githubLogin,
            githubCreatedAtMs,
            maxClaims: maxClaims ?? resolveHeliumCreditsMaxClaims(),
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(
              (): ClaimGitHubStarterResult => ({
                ok: false,
                alreadyClaimedBySelf: false,
                code: "convex_error",
                message: "Failed to persist Helium Credits claim.",
                status: emptySummary(accountId, maxClaims ?? resolveHeliumCreditsMaxClaims())
              })
            )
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
        allowedModels,
        amountMicros,
        expiresAtMs,
        githubLogin,
        githubUserId,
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
            ...(allowedModels !== undefined && allowedModels.length > 0
              ? { allowedModels: [...allowedModels] }
              : {}),
            ...(reason !== undefined ? { reason } : {}),
            ...(githubUserId !== undefined ? { githubUserId } : {}),
            ...(githubLogin !== undefined ? { githubLogin } : {}),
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
      const procEnv = buildChildProcessEnv()
      const env = resolveConvexAdminEnv()
      const maxStarterClaims = resolveStarterMaxClaims(procEnv)
      const explicitEnforce = (procEnv["OA_ENFORCE_CREDITS"] ?? "").trim().toLowerCase()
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
