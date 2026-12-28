/**
 * Production RPC Parity & Pre-Flight Spendability/Cap Helpers for `CreditLedgerService` (`#15123`).
 *
 * Bridges RPC transport (`accounts:*Internal`) with subscription renewal/status webhooks,
 * 3-bucket `spendableUsdMicros` / `keepGoingOnCredits` overflow rules, team `memberSpendCapUsdMicros`
 * alerts/hard-caps, `autoTopUpEnabled` triggers, and `ExplorerLedgerService` 25% `L0` treasury hooks.
 */
import {
  PAYG_NEVER_EXPIRES_AT_MS,
  STARTER_CREDIT_DOLLARS,
  SUBSCRIPTION_MONTHLY_GRANT_TYPE,
  SUBSCRIPTION_ROLLOVER_GRANT_TYPE,
  USD_MICROS_PER_DOLLAR,
  classifyCreditGrantBucket,
  formatUsdCredits,
  isRecurringSubscriptionTier,
  normalizeSubscriptionPlanId,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  resolveSubscriptionPlanSpec,
  subscriptionPlanToAccountPlan,
  teamCreditAccountId,
  type AccountUsageSummarySnapshot,
  type CreditLedgerPage,
  type NetworkUsageSummarySnapshot,
  type RawCreditGrantRecord,
  type RecurringSubscriptionTier,
  type SubscriptionPausedReason
} from "@openagentsinc/shared/credits.ts"
import type { MemberSpendCapAlert, SubscriptionSummary } from "@openagentsinc/shared/billing.ts"
import { Effect } from "effect"
import type { ExplorerLedgerServiceApi } from "../explorer/ExplorerLedgerService.ts"

export interface CreditSubscriptionRpcTransport {
  readonly query: <T = unknown>(
    path: string,
    args?: Record<string, unknown> | undefined
  ) => Effect.Effect<T, unknown>
  readonly mutation: <T = unknown>(
    path: string,
    args?: Record<string, unknown> | undefined
  ) => Effect.Effect<T, unknown>
}
import {
  recordCreditDebitInExplorer,
  recordCreditGrantInExplorer,
  recordGrossMarginTreasuryAllocationInExplorer
} from "../explorer/explorerChannel1Hooks.ts"
import type { TreasuryAllocationPolicyConfig } from "../explorer/treasuryAllocationPolicy.ts"
import type {
  AccountBillingProfileRecord,
  AccountCreditSummary,
  AccountSubscriptionRecord,
  ApplySubscriptionWebhookResult,
  AutoTopUpTriggerEvent,
  ClaimGitHubStarterResult,
  CreditLedgerServiceApi,
  DeductCreditsResult,
  GitHubClaimCheck,
  GrantCreditsResult,
  GrantTeamCreditsResult,
  ModelDailyNetworkSpendSnapshot,
  UpdateAccountBillingProfileInput
} from "./creditLedgerTypes.ts"
import {
  DEFAULT_AUTO_TOPUP_AMOUNT_MICROS,
  DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS,
  applySubscriptionStatusTransition,
  buildSubscriptionSummary,
  buildUsageWindowSnapshot,
  checkAndRecordMemberSpendCap,
  computeBucketedBalanceBreakdown,
  computeMemberMonthSpendMicros,
  defaultAccountSubscriptionRecord,
  emitPostDebitMemberSpendThresholdAlerts,
  hasActiveOrPausedRecurringSubscription,
  planSubscriptionRenewal,
  utcMonthStartMs,
  utcYearMonthKey
} from "./creditSubscriptionPolicy.ts"

const collectMonthlyLedgerEntriesEffect = (
  fetchPage: (opts: { readonly limit: number; readonly beforeMs?: number | undefined }) => Effect.Effect<CreditLedgerPage>,
  monthStartMs: number
): Effect.Effect<ReadonlyArray<CreditLedgerPage["entries"][number]>> =>
  Effect.gen(function* () {
    const collected: Array<CreditLedgerPage["entries"][number]> = []
    const seenIds = new Set<string>()
    let cursorBeforeMs: number | undefined = undefined
    for (let pageIdx = 0; pageIdx < 100; pageIdx += 1) {
      const page: CreditLedgerPage = yield* fetchPage({
        limit: 200,
        ...(cursorBeforeMs !== undefined ? { beforeMs: cursorBeforeMs } : {})
      })
      if (page.entries.length === 0) break
      let oldestMs = Number.POSITIVE_INFINITY
      for (const entry of page.entries) {
        if (!seenIds.has(entry.entryId)) {
          seenIds.add(entry.entryId)
          collected.push(entry)
        }
        if (entry.createdAtMs < oldestMs) oldestMs = entry.createdAtMs
      }
      if (!page.hasMore || oldestMs < monthStartMs) break
      const nextCursor: number =
        page.nextBeforeMs !== null && Number.isFinite(page.nextBeforeMs)
          ? Math.min(page.nextBeforeMs, oldestMs)
          : oldestMs
      if (cursorBeforeMs !== undefined && nextCursor >= cursorBeforeMs) break
      cursorBeforeMs = nextCursor
    }
    return collected
  })

const utcDayStartMs = (ms: number): number => {
  const d = new Date(ms)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

const emptyConvexSummary = (accountId: string, maxClaims: number): AccountCreditSummary => ({
  accountId: accountId.trim(),
  balanceUsdMicros: 0,
  spendableUsdMicros: 0,
  starterClaimed: false,
  starterGrant: null,
  starterClaimsUsed: 0,
  starterClaimsCap: maxClaims,
  starterCapReached: false,
  nearestExpiryMs: null,
  updatedMs: Date.now()
})

export const estimateCloudInferenceUpstreamCogsMicros = (
  model: string | null | undefined,
  billedMicros: number
): number => {
  if (!Number.isFinite(billedMicros) || billedMicros <= 0) return 0
  const clean = (model ?? "").trim().toLowerCase()
  const cogsBps =
    clean.includes("pq4a") || clean.includes("glimmer") || clean.includes("deepseek")
      ? 3_500
      : 6_000
  return Math.max(0, Math.min(Math.trunc(billedMicros), Math.floor((Math.trunc(billedMicros) * cogsBps) / 10_000)))
}

export interface CloudPreFlightGateBlock {
  readonly blocked: true
  readonly status: 402 | 429
  readonly body: Readonly<Record<string, unknown>>
}

export interface CloudPreFlightGatePass {
  readonly blocked: false
  readonly spendableUsdMicros: number
}

export const evaluateCloudPreFlightCreditGate = (input: {
  readonly creditLedger: CreditLedgerServiceApi
  readonly billingAccountId: string
  readonly billingTeamId?: string | null | undefined
  readonly actorAccountId?: string | null | undefined
  readonly preloadedSummary?: AccountCreditSummary | null | undefined
  readonly requiredMicros?: number | undefined
  readonly heliumDailyCapHit?: boolean | undefined
  readonly heliumCapMicros?: number | undefined
  readonly nowMs?: number | undefined
}): Effect.Effect<CloudPreFlightGateBlock | CloudPreFlightGatePass> =>
  Effect.gen(function* () {
    const now = input.nowMs ?? Date.now()
    const cleanTeam = (input.billingTeamId ?? "").trim()
    const cleanActor = (input.actorAccountId ?? "").trim()
    const minRequired = Math.max(1, Math.trunc(input.requiredMicros ?? 1))

    if (cleanTeam.length > 0 && cleanActor.length > 0 && input.creditLedger.getAccountProfile) {
      const teamProfile = yield* input.creditLedger.getAccountProfile(input.billingAccountId)
      const capMicros = teamProfile?.memberSpendCapUsdMicros ?? null
      if (capMicros !== null && capMicros > 0) {
        const monthStartMs = utcMonthStartMs(now)
        const monthSpend = input.creditLedger.sumActorMonthlyDebitMicros
          ? yield* input.creditLedger.sumActorMonthlyDebitMicros(
              input.billingAccountId,
              cleanActor,
              monthStartMs
            )
          : computeMemberMonthSpendMicros({
              entries: yield* collectMonthlyLedgerEntriesEffect(
                (opts) => input.creditLedger.listLedgerEntries(input.billingAccountId, opts),
                monthStartMs
              ),
              actorAccountId: cleanActor,
              monthKey: utcYearMonthKey(now)
            })
        if (monthSpend >= capMicros || (input.requiredMicros !== undefined && monthSpend + minRequired > capMicros)) {
          return {
            blocked: true as const,
            status: 402 as const,
            body: {
              error: `Monthly member spend cap reached (${formatUsdCredits(capMicros)}). Request a cap increase from a team owner.`,
              code: "member_spend_cap_exceeded",
              scope: "team",
              teamId: cleanTeam,
              memberMonthSpendUsdMicros: monthSpend,
              memberSpendCapUsdMicros: capMicros
            }
          }
        }
      }
    }

    const summary =
      input.preloadedSummary ?? (yield* input.creditLedger.getAccountSummary(input.billingAccountId, now))
    const spendable = summary.spendableUsdMicros ?? summary.balanceUsdMicros

    if (spendable < minRequired) {
      if (input.heliumDailyCapHit && input.heliumCapMicros !== undefined) {
        const capDollars = Math.round(input.heliumCapMicros / USD_MICROS_PER_DOLLAR)
        return {
          blocked: true as const,
          status: 429 as const,
          body: {
            error: `Today's $${capDollars.toLocaleString("en-US")} network-wide free Gemini Helium budget has been reached. Resets at 00:00 UTC, or add USD credits to continue.`,
            code: "helium_daily_cap_reached",
            dailyCapUsdMicros: input.heliumCapMicros
          }
        }
      }

      const pausedReason: SubscriptionPausedReason | null =
        summary.pausedReason ?? summary.subscription?.pausedReason ?? null
      const keepGoing = summary.keepGoingOnCredits ?? summary.subscription?.keepGoingOnCredits ?? false
      if (summary.balanceUsdMicros > 0 && (pausedReason !== null || !keepGoing)) {
        const isPaused = pausedReason === "payment_required"
        return {
          blocked: true as const,
          status: 402 as const,
          body: {
            error: isPaused
              ? "Subscription renewal payment is required and PAYG overflow is off."
              : "Monthly subscription credits are exhausted and PAYG overflow is off.",
            code: "subscription_credits_exhausted",
            keepGoingOnCredits: false,
            pausedReason,
            balanceUsdMicros: summary.balanceUsdMicros,
            spendableUsdMicros: spendable
          }
        }
      }

      const expired = Boolean(summary.starterGrant?.expired)
      return {
        blocked: true as const,
        status: 402 as const,
        body: {
          error: cleanTeam
            ? "This team's OpenAgents credit balance is $0.00."
            : summary.starterClaimed && expired
              ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
              : "Your OpenAgents credit balance is $0.00.",
          code: "credits_exhausted_or_expired",
          scope: cleanTeam ? "team" : "personal",
          ...(cleanTeam ? { teamId: cleanTeam } : {}),
          balanceUsdMicros: summary.balanceUsdMicros,
          spendableUsdMicros: spendable
        }
      }
    }

    return { blocked: false as const, spendableUsdMicros: spendable }
  })

const inferRecurringTierFromGrants = (
  grants: ReadonlyArray<RawCreditGrantRecord>
): RecurringSubscriptionTier | null => {
  for (const g of grants) {
    if (g.subscriptionPlanId && isRecurringSubscriptionTier(g.subscriptionPlanId)) {
      return g.subscriptionPlanId
    }
    const gt = g.grantType.toLowerCase()
    if (gt.includes("ultra")) return "ultra"
    if (gt.includes("super")) return "super"
    if (gt.includes("plus")) return "plus"
  }
  return null
}

export const createConvexCreditLedgerWithSubscriptions = (
  convex: CreditSubscriptionRpcTransport,
  opts?: {
    readonly enforceBalance?: boolean | undefined
    readonly maxStarterClaims?: number | undefined
    readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
    readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
    readonly defaultStarterMaxClaims: number
  }
): CreditLedgerServiceApi => {
  const maxStarterClaims =
    typeof opts?.maxStarterClaims === "number" && Number.isFinite(opts.maxStarterClaims) && opts.maxStarterClaims > 0
      ? Math.trunc(opts.maxStarterClaims)
      : (opts?.defaultStarterMaxClaims ?? 50)
  const enforceBalance = opts?.enforceBalance ?? true
  const subscriptionByAccount = new Map<string, AccountSubscriptionRecord>()
  const profileOverlayByAccount = new Map<string, Partial<AccountBillingProfileRecord>>()
  const processedWebhookEvents = new Map<string, ApplySubscriptionWebhookResult>()
  const processedInvoiceKeys = new Map<string, ApplySubscriptionWebhookResult>()
  const emittedMemberAlertKeys = new Set<string>()
  const memberAlertsByTeam = new Map<string, Array<MemberSpendCapAlert>>()
  const autoTopUpsByAccount = new Map<string, Array<AutoTopUpTriggerEvent>>()
  const retiredSubGrantIdsByAccount = new Map<string, Set<string>>()

  const recordAutoTopUp = (accountId: string, sub: AccountSubscriptionRecord | null, reason: string, nowMs: number) => {
    const ev: AutoTopUpTriggerEvent = {
      accountId,
      amountMicros: sub?.autoTopUpAmountMicros ?? DEFAULT_AUTO_TOPUP_AMOUNT_MICROS,
      thresholdMicros: sub?.autoTopUpThresholdMicros ?? DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS,
      reason,
      triggeredAtMs: nowMs
    }
    autoTopUpsByAccount.set(accountId, [...(autoTopUpsByAccount.get(accountId) ?? []), ev])
    return ev
  }

  const listGrantsEffect = (accountId: string) =>
    convex
      .query<ReadonlyArray<RawCreditGrantRecord>>("accounts:listCreditGrantsInternal", { accountId })
      .pipe(
        Effect.orElseSucceed(() => [] as ReadonlyArray<RawCreditGrantRecord>),
        Effect.map((rows) => {
          const arr = Array.isArray(rows) ? rows : ([] as ReadonlyArray<RawCreditGrantRecord>)
          const retiredSet = retiredSubGrantIdsByAccount.get(accountId.trim())
          if (!retiredSet || retiredSet.size === 0) return arr
          return arr.map((g) => (retiredSet.has(g.grantId) ? { ...g, remainingMicros: 0 } : g))
        })
      )

  const getMergedProfileEffect = (accountId: string) =>
    convex
      .query<AccountBillingProfileRecord | null>("accounts:getAccountProfileInternal", { accountId })
      .pipe(
        Effect.orElseSucceed(() => null),
        Effect.map((base) => {
          const clean = accountId.trim()
          const overlay = profileOverlayByAccount.get(clean)
          if (!base && !overlay) return null
          return {
            ...(base ?? { accountId: clean, updatedMs: Date.now() }),
            ...(overlay ?? {}),
            accountId: clean
          } as AccountBillingProfileRecord
        })
      )

  const getEnrichedSummaryEffect = (accountId: string, nowMs?: number): Effect.Effect<AccountCreditSummary> =>
    Effect.gen(function* () {
      const cleanId = accountId.trim()
      const now = nowMs ?? Date.now()
      const [base, grants, profile] = yield* Effect.all([
        convex
          .query<AccountCreditSummary>("accounts:getCreditStatusInternal", {
            accountId: cleanId,
            maxClaims: maxStarterClaims,
            ...(nowMs !== undefined ? { nowMs } : {})
          })
          .pipe(
            Effect.orElseSucceed(() => emptyConvexSummary(cleanId, maxStarterClaims)),
            Effect.map((b) => b ?? emptyConvexSummary(cleanId, maxStarterClaims))
          ),
        listGrantsEffect(cleanId),
        getMergedProfileEffect(cleanId)
      ])
      let sub = subscriptionByAccount.get(cleanId) ?? null
      if (!sub) {
        const inferred = inferRecurringTierFromGrants(grants)
        if (inferred) {
          sub = {
            ...defaultAccountSubscriptionRecord(cleanId, now),
            planId: inferred,
            status: "active"
          }
          subscriptionByAccount.set(cleanId, sub)
        }
      }
      const breakdown = computeBucketedBalanceBreakdown({
        balance: { promoMicros: base.balanceUsdMicros, promoNearestExpiryMs: base.nearestExpiryMs, updatedMs: base.updatedMs },
        grants,
        subscription: sub,
        nowMs: now
      })
      const subSummary = buildSubscriptionSummary({ accountId: cleanId, subscription: sub, breakdown })
      const usageWindow = buildUsageWindowSnapshot({
        subscription: sub,
        breakdown,
        monthlyBudgetUsdMicros: profile?.monthlyBudgetUsdMicros ?? null,
        monthSpendUsdMicros: 0,
        memberSpendCapUsdMicros: profile?.memberSpendCapUsdMicros ?? null,
        nowMs: now
      })
      return {
        ...base,
        balanceUsdMicros: breakdown.totalActiveMicros,
        spendableUsdMicros: breakdown.spendableUsdMicros,
        promoRemainingMicros: breakdown.promoRemainingMicros,
        subscriptionRemainingMicros: breakdown.subscriptionRemainingMicros,
        rolledOverMicros: sub?.rolledOverMicros ?? 0,
        paygRemainingMicros: breakdown.paygRemainingMicros,
        subscriptionPlanId: subSummary.planId,
        subscription: subSummary,
        pausedReason: subSummary.pausedReason,
        keepGoingOnCredits: subSummary.keepGoingOnCredits,
        autoTopUpEnabled: subSummary.autoTopUpEnabled,
        usageWindow
      }
    })

  return {
    mode: "convex",
    enforceBalance,
    maxStarterClaims,
    getAccountSummary: getEnrichedSummaryEffect,
    checkGitHubClaimed: (githubUserId) =>
      convex
        .query<GitHubClaimCheck>("accounts:checkGitHubClaimedInternal", { githubUserId })
        .pipe(Effect.orElseSucceed(() => ({ claimed: false, claimedByAccountId: null, githubLogin: null }))),
    claimGitHubStarter: ({ accountId, githubCreatedAtMs, githubLogin, githubUserId, nowMs }) =>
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
          Effect.orElseSucceed((): ClaimGitHubStarterResult => ({
            ok: false,
            alreadyClaimedBySelf: false,
            code: "convex_error",
            message: "Failed to persist starter credits claim.",
            status: emptyConvexSummary(accountId, maxStarterClaims)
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
    grantCredits: (gInput) =>
      convex
        .mutation<GrantCreditsResult>("accounts:grantCreditsInternal", {
          accountId: gInput.accountId,
          grantId: gInput.grantId,
          amountMicros: Math.max(0, Math.trunc(gInput.amountMicros)),
          expiresAtMs:
            gInput.bucket === "payg" && gInput.expiresAtMs <= 0
              ? PAYG_NEVER_EXPIRES_AT_MS
              : Math.trunc(gInput.expiresAtMs),
          ...(gInput.teamId !== undefined ? { teamId: gInput.teamId } : {}),
          ...(gInput.actorAccountId !== undefined ? { actorAccountId: gInput.actorAccountId } : {}),
          ...(gInput.grantType !== undefined ? { grantType: gInput.grantType } : {}),
          ...(gInput.reason !== undefined ? { reason: gInput.reason } : {}),
          ...(gInput.githubUserId !== undefined ? { githubUserId: gInput.githubUserId } : {}),
          ...(gInput.githubLogin !== undefined ? { githubLogin: gInput.githubLogin } : {}),
          ...(gInput.nowMs !== undefined ? { nowMs: gInput.nowMs } : {})
        })
        .pipe(
          Effect.tap((res) =>
            res.ok && !res.alreadyGranted && res.amountMicros > 0
              ? recordCreditGrantInExplorer(opts?.explorerLedger, {
                  entryId: `cr_${res.grantId}`,
                  accountId: gInput.accountId,
                  amountMicros: res.amountMicros,
                  grantType: gInput.grantType ?? "manual_grant",
                  reason: gInput.reason ?? gInput.grantType ?? "manual_grant",
                  nowMs: gInput.nowMs ?? res.status.updatedMs,
                  profile: profileOverlayByAccount.get(gInput.accountId.trim()) as AccountBillingProfileRecord | undefined
                })
              : Effect.void
          ),
          Effect.orElseSucceed(() => ({
            ok: false,
            alreadyGranted: false,
            grantId: gInput.grantId,
            amountMicros: Math.max(0, Math.trunc(gInput.amountMicros)),
            expiresAtMs: Math.trunc(gInput.expiresAtMs),
            code: "convex_error",
            message: "Failed to persist credit grant.",
            status: emptyConvexSummary(gInput.accountId, maxStarterClaims)
          }))
        ),
    grantTeamCredits: (gtInput) =>
      convex
        .mutation<GrantTeamCreditsResult>("accounts:grantTeamCreditsInternal", {
          teamId: gtInput.teamId,
          grantId: gtInput.grantId,
          amountMicros: Math.max(0, Math.trunc(gtInput.amountMicros)),
          expiresAtMs: Math.trunc(gtInput.expiresAtMs),
          ...(gtInput.grantType !== undefined ? { grantType: gtInput.grantType } : {}),
          ...(gtInput.reason !== undefined ? { reason: gtInput.reason } : {}),
          ...(gtInput.actorAccountId !== undefined ? { actorAccountId: gtInput.actorAccountId } : {}),
          ...(gtInput.nowMs !== undefined ? { nowMs: gtInput.nowMs } : {})
        })
        .pipe(
          Effect.tap((res) =>
            res.ok && !res.alreadyGranted && res.amountMicros > 0
              ? recordCreditGrantInExplorer(opts?.explorerLedger, {
                  entryId: `cr_${res.grantId}`,
                  accountId: teamCreditAccountId(res.teamId),
                  amountMicros: res.amountMicros,
                  grantType: gtInput.grantType ?? "team_grant",
                  reason: gtInput.reason ?? gtInput.grantType ?? "team_grant",
                  nowMs: gtInput.nowMs ?? res.status.updatedMs
                })
              : Effect.void
          ),
          Effect.orElseSucceed(() => ({
            ok: false,
            alreadyGranted: false,
            teamId: gtInput.teamId,
            teamName: null,
            grantId: gtInput.grantId,
            amountMicros: Math.max(0, Math.trunc(gtInput.amountMicros)),
            expiresAtMs: Math.trunc(gtInput.expiresAtMs),
            code: "convex_error",
            message: "Failed to persist team credit grant.",
            status: emptyConvexSummary(teamCreditAccountId(gtInput.teamId), maxStarterClaims)
          }))
        ),
    deduct: (dInput) =>
      Effect.gen(function* () {
        const now = dInput.nowMs ?? Date.now()
        const resolvedTeam = (dInput.teamId ?? "").trim() || (parseTeamCreditAccountId(dInput.accountId) ?? "")
        const billingId = resolveBillingAccountId(dInput.accountId, resolvedTeam || undefined)
        const requested = Math.max(0, Math.trunc(Number.isFinite(dInput.amountMicros) ? dInput.amountMicros : 0))
        const effectiveEnforce = dInput.allowPartialDrain === true ? false : (dInput.enforceBalance ?? enforceBalance)

        if (resolvedTeam.length > 0) {
          const prof = yield* getMergedProfileEffect(billingId)
          if (prof?.memberSpendCapUsdMicros && prof.memberSpendCapUsdMicros > 0) {
            const monthStartMs = utcMonthStartMs(now)
            const monthlyEntries = yield* collectMonthlyLedgerEntriesEffect(
              (pageOpts) =>
                convex
                  .query<CreditLedgerPage>("accounts:listCreditLedgerInternal", {
                    accountId: billingId,
                    limit: pageOpts.limit,
                    ...(pageOpts.beforeMs !== undefined ? { beforeMs: pageOpts.beforeMs } : {})
                  })
                  .pipe(
                    Effect.orElseSucceed(() => ({
                      accountId: billingId,
                      entries: [],
                      hasMore: false,
                      nextBeforeMs: null
                    }))
                  ),
              monthStartMs
            )
            const teamAlerts = memberAlertsByTeam.get(resolvedTeam) ?? []
            const capRes = checkAndRecordMemberSpendCap({
              teamId: resolvedTeam,
              actorAccountId: dInput.actorAccountId ?? dInput.accountId,
              memberSpendCapUsdMicros: prof.memberSpendCapUsdMicros,
              existingEntries: monthlyEntries,
              requestedMicros: requested,
              nowMs: now,
              emittedAlertKeys: emittedMemberAlertKeys,
              alertsLog: teamAlerts
            })
            if (teamAlerts.length > 0) memberAlertsByTeam.set(resolvedTeam, teamAlerts)
            if (!capRes.allowed) {
              const summary = yield* getEnrichedSummaryEffect(billingId, now)
              return {
                ok: false,
                status: 402,
                code: capRes.code,
                errorCode: capRes.code,
                message: capRes.message,
                memberSpendAlerts: capRes.newlyEmittedAlerts,
                memberMonthSpendUsdMicros: capRes.memberMonthSpendBeforeMicros,
                memberSpendCapUsdMicros: capRes.capMicros,
                deductedMicros: 0,
                alreadyDeducted: false,
                balanceUsdMicros: summary.balanceUsdMicros,
                spendableUsdMicros: summary.spendableUsdMicros,
                nearestExpiryMs: summary.nearestExpiryMs
              }
            }
          }
        }

        const preSummary = yield* getEnrichedSummaryEffect(billingId, now)
        const sub = subscriptionByAccount.get(billingId) ?? null
        const spendable = preSummary.spendableUsdMicros ?? preSummary.balanceUsdMicros
        const recurringActive = hasActiveOrPausedRecurringSubscription(sub)
        if (recurringActive && !sub?.keepGoingOnCredits && requested > spendable) {
          const trigger = sub?.autoTopUpEnabled
            ? recordAutoTopUp(billingId, sub, "subscription_credits_exhausted", now)
            : null
          return {
            ok: false,
            status: 402,
            code: "subscription_credits_exhausted",
            errorCode: "subscription_credits_exhausted",
            message: "Monthly subscription credits are exhausted and PAYG overflow is off.",
            keepGoingOnCredits: false,
            pausedReason: sub?.pausedReason ?? null,
            autoTopUpTriggered: trigger !== null,
            ...(trigger ? { autoTopUpAmountMicros: trigger.amountMicros } : {}),
            deductedMicros: 0,
            alreadyDeducted: false,
            balanceUsdMicros: preSummary.balanceUsdMicros,
            spendableUsdMicros: spendable,
            nearestExpiryMs: preSummary.nearestExpiryMs
          }
        }
        if (effectiveEnforce && requested > spendable) {
          const trigger = sub?.autoTopUpEnabled ? recordAutoTopUp(billingId, sub, "insufficient_credits", now) : null
          return {
            ok: false,
            status: 402,
            code: "insufficient_credits",
            errorCode: "insufficient_credits",
            message: "Insufficient USD credits.",
            autoTopUpTriggered: trigger !== null,
            ...(trigger ? { autoTopUpAmountMicros: trigger.amountMicros } : {}),
            deductedMicros: 0,
            alreadyDeducted: false,
            balanceUsdMicros: preSummary.balanceUsdMicros,
            spendableUsdMicros: spendable,
            nearestExpiryMs: preSummary.nearestExpiryMs
          }
        }

        const effectiveTurnId = dInput.turnId ?? dInput.idempotencyKey
        const res = yield* convex
          .mutation<DeductCreditsResult>("accounts:deductCreditsInternal", {
            accountId: dInput.accountId,
            amountMicros: requested,
            reason: dInput.reason,
            ...(dInput.teamId !== undefined ? { teamId: dInput.teamId } : {}),
            ...(dInput.actorAccountId !== undefined ? { actorAccountId: dInput.actorAccountId } : {}),
            ...(dInput.nowMs !== undefined ? { nowMs: dInput.nowMs } : {}),
            ...(dInput.model !== undefined ? { model: dInput.model } : {}),
            ...(dInput.conversationId !== undefined ? { conversationId: dInput.conversationId } : {}),
            ...(effectiveTurnId !== undefined ? { turnId: effectiveTurnId } : {}),
            ...(dInput.stopReason !== undefined ? { stopReason: dInput.stopReason } : {}),
            ...(dInput.inputTokens !== undefined ? { inputTokens: Math.max(0, Math.trunc(dInput.inputTokens)) } : {}),
            ...(dInput.outputTokens !== undefined ? { outputTokens: Math.max(0, Math.trunc(dInput.outputTokens)) } : {}),
            ...(dInput.cachedTokens !== undefined ? { cachedTokens: Math.max(0, Math.trunc(dInput.cachedTokens)) } : {}),
            ...(dInput.reasoningTokens !== undefined ? { reasoningTokens: Math.max(0, Math.trunc(dInput.reasoningTokens)) } : {})
          })
          .pipe(
            Effect.orElseSucceed(
              (): DeductCreditsResult => ({
                ok: false,
                deductedMicros: 0,
                balanceUsdMicros: 0,
                nearestExpiryMs: null,
                alreadyDeducted: false
              })
            )
          )

        if (effectiveEnforce && (!res.ok || (!res.alreadyDeducted && requested > 0 && res.deductedMicros < requested))) {
          return {
            ...res,
            ok: false,
            status: 402,
            code: "insufficient_credits",
            errorCode: "insufficient_credits"
          }
        }

        if (res.ok && !res.alreadyDeducted && res.deductedMicros > 0) {
          const promoBefore = preSummary.promoRemainingMicros ?? 0
          const subBefore = preSummary.subscriptionRemainingMicros ?? 0
          const promoUsed = Math.min(promoBefore, res.deductedMicros)
          const subUsed = Math.min(subBefore, Math.max(0, res.deductedMicros - promoUsed))
          const paygUsed = Math.max(0, res.deductedMicros - promoUsed - subUsed)
          const entryId = effectiveTurnId ? `debit:${billingId}:${effectiveTurnId}` : `debit:${billingId}:${dInput.reason}:${now}`
          yield* recordCreditDebitInExplorer(opts?.explorerLedger, {
            entryId,
            accountId: billingId,
            amountMicros: res.deductedMicros,
            paygDebitedMicros: paygUsed,
            model: dInput.model?.trim() || null,
            reason: dInput.reason,
            inputTokens: dInput.inputTokens ?? 0,
            outputTokens: (dInput.outputTokens ?? 0) + (dInput.reasoningTokens ?? 0),
            cachedTokens: dInput.cachedTokens ?? 0,
            nowMs: now,
            upstreamCogsMicros: dInput.upstreamCogsMicros,
            revenueKind: dInput.revenueKind,
            directPluginSplit: dInput.directPluginSplit,
            pylonSwarmSplit: dInput.pylonSwarmSplit,
            treasuryPolicy: opts?.treasuryPolicy
          })
          if (resolvedTeam.length > 0 && dInput.actorAccountId) {
            const prof = yield* getMergedProfileEffect(billingId)
            if (prof?.memberSpendCapUsdMicros && prof.memberSpendCapUsdMicros > 0) {
              const teamAlerts = memberAlertsByTeam.get(resolvedTeam) ?? []
              emitPostDebitMemberSpendThresholdAlerts({
                teamId: resolvedTeam,
                actorAccountId: dInput.actorAccountId,
                capMicros: prof.memberSpendCapUsdMicros,
                memberMonthSpendAfterMicros: res.deductedMicros,
                nowMs: now,
                emittedAlertKeys: emittedMemberAlertKeys,
                alertsLog: teamAlerts
              })
              if (teamAlerts.length > 0) memberAlertsByTeam.set(resolvedTeam, teamAlerts)
            }
          }
        }
        return res
      }),
    listLedgerEntries: (accountId, listOpts) =>
      convex
        .query<CreditLedgerPage>("accounts:listCreditLedgerInternal", {
          accountId,
          ...(listOpts?.limit !== undefined ? { limit: listOpts.limit } : {}),
          ...(listOpts?.beforeMs !== undefined ? { beforeMs: listOpts.beforeMs } : {})
        })
        .pipe(Effect.orElseSucceed(() => ({ accountId, entries: [], hasMore: false, nextBeforeMs: null }))),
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
    getModelDailyNetworkSpend: (model, nowMs) => {
      const cleanModel = model.trim().toLowerCase()
      return convex
        .query<ModelDailyNetworkSpendSnapshot>("accounts:getModelDailyNetworkSpendInternal", {
          model: cleanModel,
          ...(nowMs !== undefined ? { nowMs } : {})
        })
        .pipe(
          Effect.orElseSucceed(() => ({
            model: cleanModel,
            dayStartMs: utcDayStartMs(nowMs ?? Date.now()),
            spendUsdMicros: 0,
            requests: 0
          }))
        )
    },
    listGrants: listGrantsEffect,
    getAccountProfile: getMergedProfileEffect,
    updateAccountProfile: (input: UpdateAccountBillingProfileInput) =>
      Effect.gen(function* () {
        const clean = input.accountId.trim()
        const now = input.updatedMs ?? Date.now()
        const overlayPrev = profileOverlayByAccount.get(clean) ?? {}
        const nextOverlay: Partial<AccountBillingProfileRecord> = {
          ...overlayPrev,
          ...(input.plan !== undefined ? { plan: input.plan } : {}),
          ...(input.subscriptionPlanId !== undefined
            ? {
                subscriptionPlanId: input.subscriptionPlanId,
                plan: subscriptionPlanToAccountPlan(input.subscriptionPlanId)
              }
            : {}),
          ...(input.keepGoingOnCredits !== undefined ? { keepGoingOnCredits: input.keepGoingOnCredits } : {}),
          ...(input.autoTopUpEnabled !== undefined ? { autoTopUpEnabled: input.autoTopUpEnabled } : {}),
          ...(input.pausedReason !== undefined ? { pausedReason: input.pausedReason } : {}),
          ...(input.memberSpendCapUsdMicros !== undefined ? { memberSpendCapUsdMicros: input.memberSpendCapUsdMicros } : {}),
          ...(input.stripeSubscriptionId !== undefined ? { stripeSubscriptionId: input.stripeSubscriptionId } : {}),
          updatedMs: now
        }
        profileOverlayByAccount.set(clean, nextOverlay)
        if (input.subscriptionPlanId !== undefined || input.keepGoingOnCredits !== undefined || input.autoTopUpEnabled !== undefined) {
          const prevSub = subscriptionByAccount.get(clean) ?? defaultAccountSubscriptionRecord(clean, now)
          subscriptionByAccount.set(clean, {
            ...prevSub,
            ...(input.subscriptionPlanId !== undefined
              ? {
                  planId: input.subscriptionPlanId,
                  status:
                    isRecurringSubscriptionTier(input.subscriptionPlanId) || input.subscriptionPlanId === "enterprise"
                      ? prevSub.status === "none"
                        ? "active"
                        : prevSub.status
                      : prevSub.status
                }
              : {}),
            ...(input.keepGoingOnCredits !== undefined ? { keepGoingOnCredits: input.keepGoingOnCredits } : {}),
            ...(input.autoTopUpEnabled !== undefined ? { autoTopUpEnabled: input.autoTopUpEnabled } : {}),
            updatedMs: now
          })
        }
        const persisted = yield* convex
          .mutation<AccountBillingProfileRecord>("accounts:updateAccountBillingAndPrivacyInternal", {
            accountId: clean,
            ...(input.email !== undefined ? { email: input.email } : {}),
            ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
            ...(input.billingEmail !== undefined ? { billingEmail: input.billingEmail } : {}),
            ...(input.billingAddress !== undefined ? { billingAddress: input.billingAddress } : {}),
            ...(input.stripeCustomerId !== undefined ? { stripeCustomerId: input.stripeCustomerId } : {}),
            ...(input.monthlyBudgetUsdMicros !== undefined ? { monthlyBudgetUsdMicros: input.monthlyBudgetUsdMicros } : {}),
            ...(input.zdrPreferred !== undefined ? { zdrPreferred: input.zdrPreferred } : {}),
            ...(input.encryptionTier !== undefined ? { encryptionTier: input.encryptionTier } : {}),
            ...(input.offlineSyncPreference !== undefined ? { offlineSyncPreference: input.offlineSyncPreference } : {}),
            ...(input.promptCacheMode !== undefined ? { promptCacheMode: input.promptCacheMode } : {}),
            updatedMs: now
          })
          .pipe(Effect.orElseSucceed(() => ({ accountId: clean, updatedMs: now })))
        return { ...persisted, ...nextOverlay, accountId: clean, updatedMs: now }
      }),
    getSubscriptionState: (accountId: string, nowMs?: number): Effect.Effect<SubscriptionSummary> =>
      getEnrichedSummaryEffect(accountId, nowMs).pipe(
        Effect.map(
          (s) =>
            s.subscription ??
            buildSubscriptionSummary({
              accountId: accountId.trim(),
              subscription: subscriptionByAccount.get(accountId.trim()) ?? null,
              breakdown: computeBucketedBalanceBreakdown({
                balance: null,
                grants: [],
                subscription: null,
                nowMs: nowMs ?? Date.now()
              })
            })
        )
      ),
    updateSubscriptionSettings: (sInput) =>
      Effect.gen(function* () {
        const now = sInput.nowMs ?? Date.now()
        const billingId = resolveBillingAccountId(sInput.accountId, sInput.teamId)
        const prevSub = subscriptionByAccount.get(billingId) ?? defaultAccountSubscriptionRecord(billingId, now)
        const nextSub: AccountSubscriptionRecord = {
          ...prevSub,
          ...(sInput.planId !== undefined ? { planId: normalizeSubscriptionPlanId(sInput.planId) } : {}),
          ...(sInput.keepGoingOnCredits !== undefined ? { keepGoingOnCredits: sInput.keepGoingOnCredits } : {}),
          ...(sInput.autoTopUpEnabled !== undefined ? { autoTopUpEnabled: sInput.autoTopUpEnabled } : {}),
          ...(sInput.autoTopUpThresholdMicros !== undefined ? { autoTopUpThresholdMicros: Math.max(0, Math.trunc(sInput.autoTopUpThresholdMicros)) } : {}),
          ...(sInput.autoTopUpAmountMicros !== undefined ? { autoTopUpAmountMicros: Math.max(0, Math.trunc(sInput.autoTopUpAmountMicros)) } : {}),
          updatedMs: now
        }
        subscriptionByAccount.set(billingId, nextSub)
        profileOverlayByAccount.set(billingId, {
          ...(profileOverlayByAccount.get(billingId) ?? {}),
          subscriptionPlanId: nextSub.planId,
          plan: subscriptionPlanToAccountPlan(nextSub.planId),
          keepGoingOnCredits: nextSub.keepGoingOnCredits,
          autoTopUpEnabled: nextSub.autoTopUpEnabled,
          ...(sInput.memberSpendCapUsdMicros !== undefined ? { memberSpendCapUsdMicros: sInput.memberSpendCapUsdMicros } : {}),
          updatedMs: now
        })
        const summary = yield* getEnrichedSummaryEffect(billingId, now)
        return summary.subscription!
      }),
    applySubscriptionRenewalWebhook: (rInput) =>
      Effect.gen(function* (): Generator<Effect.Effect<unknown>, ApplySubscriptionWebhookResult, never> {
        const now = rInput.nowMs ?? Date.now()
        const resolvedTeam = (rInput.teamId ?? "").trim() || (parseTeamCreditAccountId(rInput.accountId) ?? "")
        const billingId = resolveBillingAccountId(rInput.accountId, resolvedTeam || undefined)
        const cleanEventId = rInput.eventId.trim()
        const cleanInvoiceId = rInput.invoiceId.trim()
        const invoiceKey = `${billingId}:${cleanInvoiceId}`

        const cached =
          (cleanEventId ? processedWebhookEvents.get(cleanEventId) : undefined) ??
          (cleanInvoiceId ? processedInvoiceKeys.get(invoiceKey) : undefined)
        if (cached) {
          const status = yield* getEnrichedSummaryEffect(billingId, now)
          return { ...cached, idempotentReplay: true, status }
        }

        const existingGrants = (yield* listGrantsEffect(billingId)) as ReadonlyArray<RawCreditGrantRecord>
        const alreadyPersistedMonthly = existingGrants.find((g) => g.grantId === `sub_monthly_${cleanInvoiceId}`)
        if (alreadyPersistedMonthly) {
          const status = yield* getEnrichedSummaryEffect(billingId, now)
          const replayRes: ApplySubscriptionWebhookResult = {
            ok: true,
            idempotentReplay: true,
            eventId: cleanEventId,
            eventType: "invoice.paid",
            accountId: billingId,
            planId: rInput.planId,
            rolledOverMicros: status.rolledOverMicros ?? 0,
            grantedMonthlyMicros: alreadyPersistedMonthly.initialMicros,
            newSubscriptionBucketMicros: status.subscriptionRemainingMicros ?? alreadyPersistedMonthly.remainingMicros,
            pausedReason: null,
            status
          }
          if (cleanEventId) processedWebhookEvents.set(cleanEventId, replayRes)
          processedInvoiceKeys.set(invoiceKey, replayRes)
          return replayRes
        }

        const planned = planSubscriptionRenewal({
          existingGrants,
          existingSubscription: subscriptionByAccount.get(billingId) ?? null,
          accountId: billingId,
          ...(resolvedTeam ? { teamId: resolvedTeam } : {}),
          invoiceId: cleanInvoiceId,
          planId: rInput.planId,
          stripeCustomerId: rInput.stripeCustomerId,
          stripeSubscriptionId: rInput.stripeSubscriptionId,
          keepGoingOnCredits: rInput.keepGoingOnCredits,
          currentPeriodStartMs: rInput.currentPeriodStartMs,
          currentPeriodEndMs: rInput.currentPeriodEndMs,
          nowMs: now
        })

        const retiredGrantIds: Array<string> = []
        for (const g of existingGrants) {
          if (classifyCreditGrantBucket(g.grantType, g.bucket) === "subscription" && g.remainingMicros > 0) {
            retiredGrantIds.push(g.grantId)
          }
        }
        if (retiredGrantIds.length > 0) {
          const existingSet = retiredSubGrantIdsByAccount.get(billingId) ?? new Set<string>()
          for (const gid of retiredGrantIds) existingSet.add(gid)
          retiredSubGrantIdsByAccount.set(billingId, existingSet)
          yield* convex
            .mutation("accounts:retireSubscriptionGrantsInternal", {
              accountId: billingId,
              grantIds: retiredGrantIds,
              nowMs: now
            })
            .pipe(Effect.ignore)
        }

        for (const g of planned.createdGrants) {
          const label = resolveSubscriptionPlanSpec(rInput.planId).label
          const reason =
            g.grantType === SUBSCRIPTION_ROLLOVER_GRANT_TYPE
              ? `${label} rollover credits (${cleanInvoiceId})`
              : `${label} monthly credits (${cleanInvoiceId})`
          if (resolvedTeam.length > 0) {
            yield* convex
              .mutation("accounts:grantTeamCreditsInternal", {
                teamId: resolvedTeam,
                grantId: g.grantId,
                amountMicros: g.initialMicros,
                expiresAtMs: g.expiresAtMs,
                grantType: g.grantType,
                reason,
                ...(rInput.actorAccountId ? { actorAccountId: rInput.actorAccountId } : {}),
                nowMs: now
              })
              .pipe(Effect.ignore)
          } else {
            yield* convex
              .mutation("accounts:grantCreditsInternal", {
                accountId: billingId,
                grantId: g.grantId,
                amountMicros: g.initialMicros,
                expiresAtMs: g.expiresAtMs,
                grantType: g.grantType,
                reason,
                nowMs: now
              })
              .pipe(Effect.ignore)
          }
        }

        subscriptionByAccount.set(billingId, planned.nextSubscription)
        profileOverlayByAccount.set(billingId, {
          ...(profileOverlayByAccount.get(billingId) ?? {}),
          plan: "pro",
          subscriptionPlanId: rInput.planId,
          keepGoingOnCredits: planned.nextSubscription.keepGoingOnCredits,
          pausedReason: null,
          ...(rInput.stripeCustomerId ? { stripeCustomerId: rInput.stripeCustomerId.trim() } : {}),
          ...(rInput.stripeSubscriptionId ? { stripeSubscriptionId: rInput.stripeSubscriptionId.trim() } : {}),
          updatedMs: now
        })
        if (rInput.stripeCustomerId && resolvedTeam.length === 0) {
          yield* convex
            .mutation("accounts:updateAccountBillingAndPrivacyInternal", {
              accountId: billingId,
              stripeCustomerId: rInput.stripeCustomerId.trim(),
              updatedMs: now
            })
            .pipe(Effect.ignore)
        }

        const status = (yield* getEnrichedSummaryEffect(billingId, now)) as AccountCreditSummary
        const spec = resolveSubscriptionPlanSpec(rInput.planId)
        yield* Effect.all([
          recordCreditGrantInExplorer(opts?.explorerLedger, {
            entryId: `cr_${SUBSCRIPTION_MONTHLY_GRANT_TYPE}_${cleanInvoiceId}`,
            accountId: billingId,
            amountMicros: planned.grantedMonthlyMicros,
            grantType: `stripe_subscription_${rInput.planId}`,
            reason: `Stripe ${spec.label} subscription renewal (${cleanInvoiceId})`,
            nowMs: now
          }),
          recordGrossMarginTreasuryAllocationInExplorer(opts?.explorerLedger, {
            anchorSeed: `stripe_invoice:${cleanInvoiceId}`,
            realizedCloudRevenueMicros: spec.monthlyPriceMicros,
            upstreamCogsMicros: rInput.upstreamCogsMicros ?? 0,
            revenueKind: "subscription_invoice",
            policy: opts?.treasuryPolicy,
            nowMs: now,
            buyerAccountId: billingId,
            periodLabel: `${spec.label} subscription margin (${cleanInvoiceId})`,
            sourceProofRef: `cr_${SUBSCRIPTION_MONTHLY_GRANT_TYPE}_${cleanInvoiceId}`
          })
        ]).pipe(Effect.ignore)

        const out: ApplySubscriptionWebhookResult = {
          ok: true,
          idempotentReplay: false,
          eventId: cleanEventId,
          eventType: "invoice.paid",
          accountId: billingId,
          planId: rInput.planId,
          rolledOverMicros: planned.rolledOverMicros,
          grantedMonthlyMicros: planned.grantedMonthlyMicros,
          newSubscriptionBucketMicros: planned.newSubscriptionBucketMicros,
          pausedReason: null,
          status
        }
        if (cleanEventId) processedWebhookEvents.set(cleanEventId, out)
        processedInvoiceKeys.set(invoiceKey, out)
        return out
      }) as Effect.Effect<ApplySubscriptionWebhookResult>,
    applySubscriptionStatusWebhook: (stInput) =>
      Effect.gen(function* () {
        const now = stInput.nowMs ?? Date.now()
        const resolvedTeam = (stInput.teamId ?? "").trim() || (parseTeamCreditAccountId(stInput.accountId) ?? "")
        const billingId = resolveBillingAccountId(stInput.accountId, resolvedTeam || undefined)
        const cleanEventId = stInput.eventId.trim()
        const cached = cleanEventId ? processedWebhookEvents.get(cleanEventId) : undefined
        if (cached) {
          const status = yield* getEnrichedSummaryEffect(billingId, now)
          return { ...cached, idempotentReplay: true, status }
        }
        const nextSub = applySubscriptionStatusTransition({
          existingSubscription: subscriptionByAccount.get(billingId) ?? null,
          accountId: billingId,
          eventType: stInput.eventType,
          planId: stInput.planId,
          stripeCustomerId: stInput.stripeCustomerId,
          stripeSubscriptionId: stInput.stripeSubscriptionId,
          pausedReason: stInput.pausedReason,
          keepGoingOnCredits: stInput.keepGoingOnCredits,
          cancelAtPeriodEnd: stInput.cancelAtPeriodEnd,
          currentPeriodStartMs: stInput.currentPeriodStartMs,
          currentPeriodEndMs: stInput.currentPeriodEndMs,
          nowMs: now
        })
        subscriptionByAccount.set(billingId, nextSub)
        profileOverlayByAccount.set(billingId, {
          ...(profileOverlayByAccount.get(billingId) ?? {}),
          plan: nextSub.status === "cancelled" ? "local" : subscriptionPlanToAccountPlan(nextSub.planId),
          subscriptionPlanId: nextSub.planId,
          keepGoingOnCredits: nextSub.keepGoingOnCredits,
          pausedReason: nextSub.pausedReason,
          updatedMs: now
        })
        const status = yield* getEnrichedSummaryEffect(billingId, now)
        const out: ApplySubscriptionWebhookResult = {
          ok: true,
          idempotentReplay: false,
          eventId: cleanEventId,
          eventType: stInput.eventType,
          accountId: billingId,
          planId: nextSub.planId,
          rolledOverMicros: nextSub.rolledOverMicros,
          grantedMonthlyMicros: 0,
          newSubscriptionBucketMicros: status.subscriptionRemainingMicros ?? 0,
          pausedReason: nextSub.pausedReason,
          status
        }
        if (cleanEventId) processedWebhookEvents.set(cleanEventId, out)
        return out
      }),
    listMemberSpendAlerts: (teamId: string) =>
      Effect.sync(() => [...(memberAlertsByTeam.get(teamId.trim()) ?? [])]),
    listAutoTopUpTriggers: (accountId: string) =>
      Effect.sync(() => [...(autoTopUpsByAccount.get(accountId.trim()) ?? [])])
  }
}
