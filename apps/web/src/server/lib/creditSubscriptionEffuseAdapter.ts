/**
 * Effuse `Db`-Backed Subscription, 3-Bucket Overflow, Member Spend Cap & Treasury Layer (`#15123`, `#15132`).
 *
 * Wraps `D1AccountsRepository` + `D1CreditsRepository` (`makeEffuseDb` / `makeMemory`) with zero
 * legacy RPC dependencies while preserving ACID SQL grant/ledger persistence across SQLite & PostgreSQL.
 */
import {
  SUBSCRIPTION_MONTHLY_GRANT_TYPE,
  SUBSCRIPTION_ROLLOVER_GRANT_TYPE,
  classifyCreditGrantBucket,
  isRecurringSubscriptionTier,
  normalizeSubscriptionPlanId,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  resolveSubscriptionPlanSpec,
  starterGitHubGrantId,
  STARTER_CREDIT_MICROS,
  STARTER_GRANT_TYPE,
  subscriptionPlanToAccountPlan,
  teamCreditAccountId,
  utcDayStartMs,
  type RawCreditGrantRecord,
  type RecurringSubscriptionTier
} from "@openagentsinc/shared/credits.ts"
import type { MemberSpendCapAlert, SubscriptionSummary } from "@openagentsinc/shared/billing.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Effect } from "effect"
import type {
  D1AccountsRepository,
  D1CreditsRepository
} from "../domains/d1-accounts-billing/index.ts"
import {
  recordCreditDebitInExplorer,
  recordCreditGrantInExplorer,
  recordGrossMarginTreasuryAllocationInExplorer,
  type TreasuryAllocationPolicyConfig
} from "../explorer/explorerChannel1Hooks.ts"
import type { ExplorerLedgerServiceApi } from "../explorer/ExplorerLedgerService.ts"
import {
  emptyAccountCreditSummary as emptySummary,
  type AccountBillingProfileRecord,
  type AccountCreditSummary,
  type AccountSubscriptionRecord,
  type ApplySubscriptionWebhookResult,
  type AutoTopUpTriggerEvent,
  type ClaimGitHubStarterResult,
  type CreditLedgerServiceApi,
  type DeductCreditsResult,
  type GrantCreditsResult,
  type GrantTeamCreditsResult,
  type UpdateAccountBillingProfileInput
} from "./creditLedgerTypes.ts"
import {
  DEFAULT_AUTO_TOPUP_AMOUNT_MICROS,
  DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS,
  applySubscriptionStatusTransition,
  buildSubscriptionSummary,
  buildUsageWindowSnapshot,
  checkAndRecordMemberSpendCap,
  computeBucketedBalanceBreakdown,
  defaultAccountSubscriptionRecord,
  emitPostDebitMemberSpendThresholdAlerts,
  executeThreeBucketDebit,
  planSubscriptionRenewal
} from "./creditSubscriptionPolicy.ts"

export interface EffuseCreditLedgerSubscriptionDeps {
  readonly mode: CreditLedgerServiceApi["mode"]
  readonly accountsRepo: D1AccountsRepository
  readonly creditsRepo: D1CreditsRepository
  readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
  readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
  readonly onAutoTopUp?: ((event: AutoTopUpTriggerEvent) => void) | undefined
}

const logAndRecoverDbError = <A>(scope: string, fallback: () => A) =>
  (err: unknown): Effect.Effect<A> =>
    Effect.sync(() => {
      recordNonFatalError(scope, err)
      return fallback()
    })

const inferRecurringTierFromGrants = (
  grants: ReadonlyArray<RawCreditGrantRecord>
): RecurringSubscriptionTier | null => {
  for (const g of grants) {
    if (g.grantType === SUBSCRIPTION_MONTHLY_GRANT_TYPE || g.grantType.startsWith("stripe_subscription_")) {
      const gt = g.grantType.toLowerCase()
      if (gt.includes("ultra")) return "ultra"
      if (gt.includes("super")) return "super"
      if (gt.includes("plus")) return "plus"
    }
  }
  return null
}

export const makeEffuseCreditLedgerWithSubscriptions = (
  deps: EffuseCreditLedgerSubscriptionDeps
): CreditLedgerServiceApi & {
  readonly reserveCredits: D1CreditsRepository["reserveCredits"]
  readonly settleReservation: D1CreditsRepository["settleReservation"]
  readonly refundCredits: D1CreditsRepository["refundCredits"]
  readonly accounts: D1AccountsRepository
} => {
  const { accountsRepo, creditsRepo } = deps
  const subscriptionByAccount = new Map<string, AccountSubscriptionRecord>()
  const profileOverlayByAccount = new Map<string, Partial<AccountBillingProfileRecord>>()
  const processedWebhookEvents = new Map<string, ApplySubscriptionWebhookResult>()
  const processedInvoiceKeys = new Map<string, ApplySubscriptionWebhookResult>()
  const memberAlertsByTeam = new Map<string, Array<MemberSpendCapAlert>>()
  const emittedMemberAlertKeys = new Set<string>()
  const autoTopUpsByAccount = new Map<string, Array<AutoTopUpTriggerEvent>>()

  const recordAutoTopUp = (
    accountId: string,
    sub: AccountSubscriptionRecord | null,
    reason: string,
    nowMs: number
  ): AutoTopUpTriggerEvent => {
    const ev: AutoTopUpTriggerEvent = {
      accountId,
      amountMicros: sub?.autoTopUpAmountMicros ?? DEFAULT_AUTO_TOPUP_AMOUNT_MICROS,
      thresholdMicros: sub?.autoTopUpThresholdMicros ?? DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS,
      reason,
      triggeredAtMs: nowMs
    }
    autoTopUpsByAccount.set(accountId, [...(autoTopUpsByAccount.get(accountId) ?? []), ev])
    if (deps.onAutoTopUp) {
      try {
        deps.onAutoTopUp(ev)
      } catch (err) {
        recordNonFatalError("CreditLedgerService.onAutoTopUp", err)
      }
    }
    return ev
  }

  const listGrantsSafe = (accountId: string): Effect.Effect<ReadonlyArray<RawCreditGrantRecord>> =>
    creditsRepo
      .listGrants(accountId)
      .pipe(
        Effect.catch(
          logAndRecoverDbError(
            "CreditLedgerService.listGrants",
            (): ReadonlyArray<RawCreditGrantRecord> => []
          )
        )
      )

  const getMergedProfileSafe = (
    accountId: string
  ): Effect.Effect<AccountBillingProfileRecord | null> =>
    accountsRepo.getAccountProfile(accountId).pipe(
      Effect.catch(logAndRecoverDbError("CreditLedgerService.getAccountProfile", () => null)),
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

  const getEnrichedSummaryEffect = (
    accountId: string,
    nowMs?: number
  ): Effect.Effect<AccountCreditSummary> =>
    Effect.gen(function* () {
      const cleanId = accountId.trim()
      const now = nowMs ?? Date.now()
      const [base, grants, profile] = yield* Effect.all([
        creditsRepo
          .getAccountSummary(cleanId, nowMs)
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.getAccountSummary", () =>
                emptySummary(cleanId, creditsRepo.maxStarterClaims)
              )
            )
          ),
        listGrantsSafe(cleanId),
        getMergedProfileSafe(cleanId)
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
        balance: {
          promoMicros: base.balanceUsdMicros,
          promoNearestExpiryMs: base.nearestExpiryMs,
          updatedMs: base.updatedMs
        },
        grants,
        subscription: sub,
        nowMs: now
      })
      const subSummary = buildSubscriptionSummary({
        accountId: cleanId,
        subscription: sub,
        breakdown
      })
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
    mode: deps.mode,
    enforceBalance: creditsRepo.enforceBalance,
    maxStarterClaims: creditsRepo.maxStarterClaims,
    subscribeBalanceChanges: creditsRepo.subscribeBalanceChanges,
    accounts: accountsRepo,

    getAccountSummary: getEnrichedSummaryEffect,

    checkGitHubClaimed: (githubUserId) =>
      creditsRepo
        .checkGitHubClaimed(githubUserId)
        .pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.checkGitHubClaimed", () => ({
              claimed: false,
              claimedByAccountId: null,
              githubLogin: null
            }))
          )
        ),

    claimGitHubStarter: (input) =>
      creditsRepo.claimGitHubStarter(input).pipe(
        Effect.tap((res) =>
          res.ok && !res.alreadyClaimedBySelf
            ? getMergedProfileSafe(input.accountId.trim()).pipe(
                Effect.flatMap((profile) =>
                  recordCreditGrantInExplorer(deps.explorerLedger, {
                    entryId: `cr_${starterGitHubGrantId(input.githubUserId.trim())}`,
                    accountId: input.accountId.trim(),
                    amountMicros: STARTER_CREDIT_MICROS,
                    grantType: STARTER_GRANT_TYPE,
                    reason: STARTER_GRANT_TYPE,
                    nowMs: input.nowMs ?? res.status.updatedMs,
                    profile: profile ?? undefined
                  })
                )
              )
            : Effect.void
        ),
        Effect.catch((err) =>
          Effect.sync(() => {
            recordNonFatalError("CreditLedgerService.claimGitHubStarter", err)
            return {
              ok: false,
              alreadyClaimedBySelf: false,
              code: "ledger_unavailable",
              message: err instanceof Error ? err.message : String(err),
              status: emptySummary(input.accountId, creditsRepo.maxStarterClaims)
            } satisfies ClaimGitHubStarterResult
          })
        )
      ),

    bumpStarterCreditsTo100: (input) =>
      creditsRepo.bumpStarterCreditsTo100(input).pipe(
        Effect.catch(
          logAndRecoverDbError("CreditLedgerService.bumpStarterCreditsTo100", () => ({
            dryRun: input?.dryRun === true,
            totalStarterGrants: 0,
            upgradedCount: 0,
            alreadyAtTargetCount: 0,
            totalDeltaMicros: 0,
            upgradedAccounts: []
          }))
        )
      ),

    grantCredits: (input) =>
      creditsRepo.grantCredits(input).pipe(
        Effect.tap((res) => {
          if (!res.ok || res.alreadyGranted || res.amountMicros <= 0) return Effect.void
          const billingId = resolveBillingAccountId(input.accountId, input.teamId)
          return getMergedProfileSafe(billingId).pipe(
            Effect.flatMap((profile) =>
              recordCreditGrantInExplorer(deps.explorerLedger, {
                entryId: `cr_${res.grantId}`,
                accountId: billingId,
                amountMicros: res.amountMicros,
                grantType: input.grantType?.trim() || "manual_grant",
                reason: input.reason?.trim() || input.grantType?.trim() || "manual_grant",
                nowMs: input.nowMs ?? res.status.updatedMs,
                profile: profile ?? undefined
              })
            )
          )
        }),
        Effect.catch((err) =>
          Effect.sync(() => {
            recordNonFatalError("CreditLedgerService.grantCredits", err)
            return {
              ok: false,
              alreadyGranted: false,
              grantId: input.grantId,
              amountMicros: input.amountMicros,
              expiresAtMs: input.expiresAtMs,
              code: "ledger_unavailable",
              message: err instanceof Error ? err.message : String(err),
              status: emptySummary(input.accountId, creditsRepo.maxStarterClaims)
            } satisfies GrantCreditsResult
          })
        )
      ),

    grantTeamCredits: (input) =>
      creditsRepo.grantTeamCredits(input).pipe(
        Effect.tap((res) => {
          if (!res.ok || res.alreadyGranted || res.amountMicros <= 0) return Effect.void
          const billingId = teamCreditAccountId(res.teamId)
          return getMergedProfileSafe(billingId).pipe(
            Effect.flatMap((profile) =>
              recordCreditGrantInExplorer(deps.explorerLedger, {
                entryId: `cr_${res.grantId}`,
                accountId: billingId,
                amountMicros: res.amountMicros,
                grantType: input.grantType?.trim() || "team_grant",
                reason: input.reason?.trim() || input.grantType?.trim() || "team_grant",
                nowMs: input.nowMs ?? res.status.updatedMs,
                profile: profile ?? undefined
              })
            )
          )
        }),
        Effect.catch((err) =>
          Effect.sync(() => {
            recordNonFatalError("CreditLedgerService.grantTeamCredits", err)
            return {
              ok: false,
              alreadyGranted: false,
              teamId: input.teamId,
              teamName: null,
              grantId: input.grantId,
              amountMicros: input.amountMicros,
              expiresAtMs: input.expiresAtMs,
              code: "ledger_unavailable",
              message: err instanceof Error ? err.message : String(err),
              status: emptySummary(
                teamCreditAccountId(input.teamId.trim()),
                creditsRepo.maxStarterClaims
              )
            } satisfies GrantTeamCreditsResult
          })
        )
      ),

    deduct: (dInput) =>
      Effect.gen(function* () {
        const now = dInput.nowMs ?? Date.now()
        const resolvedTeam =
          (dInput.teamId ?? "").trim() || (parseTeamCreditAccountId(dInput.accountId) ?? "")
        const billingId = resolveBillingAccountId(dInput.accountId, resolvedTeam || undefined)
        const cleanActorId =
          dInput.actorAccountId?.trim() ||
          (resolvedTeam.length > 0 && parseTeamCreditAccountId(dInput.accountId) === null
            ? dInput.accountId.trim()
            : "")
        const requested = Math.max(
          0,
          Math.trunc(Number.isFinite(dInput.amountMicros) ? dInput.amountMicros : 0)
        )
        const effectiveEnforce =
          dInput.allowPartialDrain === true
            ? false
            : (dInput.enforceBalance ?? creditsRepo.enforceBalance)

        let memberSpendBefore = 0
        let memberCapMicros: number | null = null
        if (resolvedTeam.length > 0) {
          const prof = yield* getMergedProfileSafe(billingId)
          memberCapMicros = prof?.memberSpendCapUsdMicros ?? null
          if (memberCapMicros !== null && memberCapMicros > 0) {
            const page = yield* creditsRepo
              .listLedgerEntries(billingId, { limit: 200 })
              .pipe(
                Effect.catch(
                  logAndRecoverDbError("CreditLedgerService.listLedgerEntries", () => ({
                    accountId: billingId,
                    entries: [],
                    hasMore: false,
                    nextBeforeMs: null
                  }))
                )
              )
            const teamAlerts = memberAlertsByTeam.get(resolvedTeam) ?? []
            const capRes = checkAndRecordMemberSpendCap({
              teamId: resolvedTeam,
              actorAccountId: cleanActorId || null,
              memberSpendCapUsdMicros: memberCapMicros,
              existingEntries: page.entries,
              requestedMicros: requested,
              nowMs: now,
              emittedAlertKeys: emittedMemberAlertKeys,
              alertsLog: teamAlerts
            })
            memberSpendBefore = capRes.memberMonthSpendBeforeMicros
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
              } satisfies DeductCreditsResult
            }
          }
        }

        const [grants, profile] = yield* Effect.all([
          listGrantsSafe(billingId),
          getMergedProfileSafe(billingId)
        ])
        const sub = subscriptionByAccount.get(billingId) ?? null
        const subPaused =
          sub !== null && (sub.pausedReason !== null || sub.status === "paused")
        const gate = executeThreeBucketDebit({
          grants,
          subscription: sub,
          requestedMicros: requested,
          nowMs: now,
          enforceBalance: effectiveEnforce
        })

        // Only short-circuit before hitting SQL if this is NOT an idempotent replay!
        if (gate.blockedByOverflowGate || (effectiveEnforce && gate.insufficientBalance)) {
          // Check idempotency replay in ledger first if idempotencyKey/turnId supplied
          const cleanKey = (dInput.idempotencyKey ?? "").trim()
          const cleanTurn = (dInput.turnId ?? "").trim()
          if (cleanKey.length > 0 || cleanTurn.length > 0) {
            const page = yield* creditsRepo
              .listLedgerEntries(billingId, { limit: 200 })
              .pipe(Effect.orElseSucceed(() => ({ accountId: billingId, entries: [], hasMore: false, nextBeforeMs: null })))
            const expectedEntryId = cleanKey.length > 0 ? `debit:${billingId}:${cleanKey}` : ""
            const matched = page.entries.some(
              (e) =>
                e.kind === "debit" &&
                ((expectedEntryId.length > 0 && e.entryId === expectedEntryId) ||
                  (cleanTurn.length > 0 && e.turnId === cleanTurn))
            )
            if (matched) {
              const summary = yield* getEnrichedSummaryEffect(billingId, now)
              return {
                ok: true,
                deductedMicros: 0,
                alreadyDeducted: true,
                balanceUsdMicros: summary.balanceUsdMicros,
                spendableUsdMicros: summary.spendableUsdMicros,
                nearestExpiryMs: summary.nearestExpiryMs
              }
            }
          }

          const autoTopUpEnabled =
            sub?.autoTopUpEnabled === true || profile?.autoTopUpEnabled === true
          const reason = gate.code ?? "insufficient_credits"
          const trigger = autoTopUpEnabled
            ? recordAutoTopUp(billingId, sub, reason, now)
            : null
          const summary = yield* getEnrichedSummaryEffect(billingId, now)
          return {
            ok: false,
            status: 402,
            code: reason,
            errorCode: reason,
            message: gate.message,
            ...(gate.actionableGuidance ? { actionableGuidance: gate.actionableGuidance } : {}),
            ...(gate.blockedByOverflowGate ? { keepGoingOnCredits: false } : {}),
            pausedReason: sub?.pausedReason ?? null,
            autoTopUpTriggered: trigger !== null,
            ...(trigger ? { autoTopUpAmountMicros: trigger.amountMicros } : {}),
            deductedMicros: 0,
            alreadyDeducted: false,
            balanceUsdMicros: summary.balanceUsdMicros,
            spendableUsdMicros: summary.spendableUsdMicros,
            nearestExpiryMs: summary.nearestExpiryMs
          } satisfies DeductCreditsResult
        }

        const skipPayg = sub !== null && sub.status !== "none" && sub.status !== "cancelled" && !sub.keepGoingOnCredits
        const res = yield* creditsRepo
          .deduct({
            ...dInput,
            skipSubscriptionBucket: subPaused,
            skipPaygBucket: skipPayg
          })
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.deduct", (): DeductCreditsResult => ({
                ok: false,
                deductedMicros: 0,
                balanceUsdMicros: 0,
                nearestExpiryMs: null
              }))
            )
          )

        if (!res.ok || res.alreadyDeducted) {
          return res
        }

        let newlyEmittedAlerts: ReadonlyArray<MemberSpendCapAlert> | undefined
        if (res.deductedMicros > 0) {
          const cleanKey = dInput.idempotencyKey?.trim() ?? ""
          const entryId =
            cleanKey.length > 0
              ? `debit:${billingId}:${cleanKey}`
              : `debit:${billingId}:${dInput.turnId || dInput.reason}:${now}`
          const safeInt = (v: number | undefined): number =>
            typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0
          yield* recordCreditDebitInExplorer(deps.explorerLedger, {
            entryId,
            accountId: billingId,
            amountMicros: res.deductedMicros,
            ...(res.debitedByBucket !== undefined
              ? { paygDebitedMicros: res.debitedByBucket.paygMicros }
              : {}),
            model: dInput.model?.trim() || null,
            reason: dInput.reason,
            inputTokens: safeInt(dInput.inputTokens),
            outputTokens: safeInt(dInput.outputTokens) + safeInt(dInput.reasoningTokens),
            cachedTokens: safeInt(dInput.cachedTokens),
            nowMs: now,
            profile: profile ?? undefined,
            upstreamCogsMicros: dInput.upstreamCogsMicros,
            revenueKind: dInput.revenueKind,
            directPluginSplit: dInput.directPluginSplit,
            pylonSwarmSplit: dInput.pylonSwarmSplit,
            treasuryPolicy: deps.treasuryPolicy
          })

          if (resolvedTeam.length > 0 && cleanActorId.length > 0 && memberCapMicros && memberCapMicros > 0) {
            const teamAlerts = memberAlertsByTeam.get(resolvedTeam) ?? []
            newlyEmittedAlerts = emitPostDebitMemberSpendThresholdAlerts({
              teamId: resolvedTeam,
              actorAccountId: cleanActorId,
              capMicros: memberCapMicros,
              memberMonthSpendAfterMicros: memberSpendBefore + res.deductedMicros,
              nowMs: now,
              emittedAlertKeys: emittedMemberAlertKeys,
              alertsLog: teamAlerts
            })
            if (teamAlerts.length > 0) memberAlertsByTeam.set(resolvedTeam, teamAlerts)
          }
        }

        return {
          ...res,
          ...(newlyEmittedAlerts && newlyEmittedAlerts.length > 0
            ? { memberSpendAlerts: newlyEmittedAlerts }
            : {})
        }
      }),

    reserveCredits: creditsRepo.reserveCredits,
    settleReservation: creditsRepo.settleReservation,
    refundCredits: creditsRepo.refundCredits,

    listGrants: listGrantsSafe,

    listLedgerEntries: (accountId, listOpts) =>
      creditsRepo
        .listLedgerEntries(accountId, listOpts)
        .pipe(
          Effect.catch(
            logAndRecoverDbError("CreditLedgerService.listLedgerEntries", () => ({
              accountId: accountId.trim(),
              entries: [],
              hasMore: false,
              nextBeforeMs: null
            }))
          )
        ),

    getUsageSummary: (accountId, nowMs, timeZone) =>
      creditsRepo.getUsageSummary(accountId, nowMs, timeZone).pipe(
        Effect.catch(
          logAndRecoverDbError("CreditLedgerService.getUsageSummary", () => ({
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
        )
      ),

    getNetworkUsageSummary: (nowMs, timeZone) =>
      creditsRepo.getNetworkUsageSummary(nowMs, timeZone).pipe(
        Effect.catch(
          logAndRecoverDbError("CreditLedgerService.getNetworkUsageSummary", () => ({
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
            activeAccounts: 0,
            hourlySeries: [],
            dailySeries: []
          }))
        )
      ),

    getModelDailyNetworkSpend: (model, nowMs) =>
      creditsRepo.getModelDailyNetworkSpend(model, nowMs).pipe(
        Effect.catch(
          logAndRecoverDbError("CreditLedgerService.getModelDailyNetworkSpend", () => ({
            model: model.trim().toLowerCase(),
            dayStartMs: utcDayStartMs(nowMs ?? Date.now()),
            spendUsdMicros: 0,
            requests: 0
          }))
        )
      ),

    getAccountProfile: getMergedProfileSafe,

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
          ...(input.keepGoingOnCredits !== undefined
            ? { keepGoingOnCredits: input.keepGoingOnCredits }
            : {}),
          ...(input.autoTopUpEnabled !== undefined
            ? { autoTopUpEnabled: input.autoTopUpEnabled }
            : {}),
          ...(input.pausedReason !== undefined ? { pausedReason: input.pausedReason } : {}),
          ...(input.memberSpendCapUsdMicros !== undefined
            ? { memberSpendCapUsdMicros: input.memberSpendCapUsdMicros }
            : {}),
          ...(input.stripeSubscriptionId !== undefined
            ? { stripeSubscriptionId: input.stripeSubscriptionId }
            : {}),
          updatedMs: now
        }
        profileOverlayByAccount.set(clean, nextOverlay)
        if (
          input.subscriptionPlanId !== undefined ||
          input.keepGoingOnCredits !== undefined ||
          input.autoTopUpEnabled !== undefined
        ) {
          const prevSub =
            subscriptionByAccount.get(clean) ?? defaultAccountSubscriptionRecord(clean, now)
          subscriptionByAccount.set(clean, {
            ...prevSub,
            ...(input.subscriptionPlanId !== undefined
              ? {
                  planId: input.subscriptionPlanId,
                  status:
                    isRecurringSubscriptionTier(input.subscriptionPlanId) ||
                    input.subscriptionPlanId === "enterprise"
                      ? prevSub.status === "none"
                        ? "active"
                        : prevSub.status
                      : prevSub.status
                }
              : {}),
            ...(input.keepGoingOnCredits !== undefined
              ? { keepGoingOnCredits: input.keepGoingOnCredits }
              : {}),
            ...(input.autoTopUpEnabled !== undefined
              ? { autoTopUpEnabled: input.autoTopUpEnabled }
              : {}),
            updatedMs: now
          })
        }
        const persisted = yield* accountsRepo
          .updateAccountProfile(input)
          .pipe(
            Effect.catch(
              logAndRecoverDbError("CreditLedgerService.updateAccountProfile", () => ({
                accountId: clean,
                updatedMs: now
              }))
            )
          )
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
        const prevSub =
          subscriptionByAccount.get(billingId) ?? defaultAccountSubscriptionRecord(billingId, now)
        const nextSub: AccountSubscriptionRecord = {
          ...prevSub,
          ...(sInput.planId !== undefined
            ? { planId: normalizeSubscriptionPlanId(sInput.planId) }
            : {}),
          ...(sInput.keepGoingOnCredits !== undefined
            ? { keepGoingOnCredits: sInput.keepGoingOnCredits }
            : {}),
          ...(sInput.autoTopUpEnabled !== undefined
            ? { autoTopUpEnabled: sInput.autoTopUpEnabled }
            : {}),
          ...(sInput.autoTopUpThresholdMicros !== undefined
            ? { autoTopUpThresholdMicros: Math.max(0, Math.trunc(sInput.autoTopUpThresholdMicros)) }
            : {}),
          ...(sInput.autoTopUpAmountMicros !== undefined
            ? { autoTopUpAmountMicros: Math.max(0, Math.trunc(sInput.autoTopUpAmountMicros)) }
            : {}),
          updatedMs: now
        }
        subscriptionByAccount.set(billingId, nextSub)
        profileOverlayByAccount.set(billingId, {
          ...(profileOverlayByAccount.get(billingId) ?? {}),
          subscriptionPlanId: nextSub.planId,
          plan: subscriptionPlanToAccountPlan(nextSub.planId),
          keepGoingOnCredits: nextSub.keepGoingOnCredits,
          autoTopUpEnabled: nextSub.autoTopUpEnabled,
          ...(sInput.memberSpendCapUsdMicros !== undefined
            ? { memberSpendCapUsdMicros: sInput.memberSpendCapUsdMicros }
            : {}),
          updatedMs: now
        })
        const summary = yield* getEnrichedSummaryEffect(billingId, now)
        return summary.subscription!
      }),

    applySubscriptionRenewalWebhook: (rInput) =>
      Effect.gen(function* () {
        const now = rInput.nowMs ?? Date.now()
        const resolvedTeam =
          (rInput.teamId ?? "").trim() || (parseTeamCreditAccountId(rInput.accountId) ?? "")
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

        const existingGrants = yield* listGrantsSafe(billingId)
        const alreadyPersistedMonthly = existingGrants.find(
          (g) => g.grantId === `sub_monthly_${cleanInvoiceId}`
        )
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
            newSubscriptionBucketMicros:
              status.subscriptionRemainingMicros ?? alreadyPersistedMonthly.remainingMicros,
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

        let priorSubRemainingToRetire = 0
        for (const g of existingGrants) {
          if (
            classifyCreditGrantBucket(g.grantType, g.bucket) === "subscription" &&
            g.remainingMicros > 0 &&
            now < g.expiresAtMs
          ) {
            priorSubRemainingToRetire += Math.trunc(g.remainingMicros)
          }
        }
        if (priorSubRemainingToRetire > 0) {
          yield* creditsRepo
            .deduct({
              accountId: billingId,
              amountMicros: priorSubRemainingToRetire,
              reason: `subscription_cycle_retire:${cleanInvoiceId}`,
              turnId: `sub_retire_${cleanInvoiceId}`,
              onlySubscriptionBucket: true,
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
            yield* creditsRepo
              .grantTeamCredits({
                teamId: resolvedTeam,
                grantId: g.grantId,
                amountMicros: g.initialMicros,
                expiresAtMs: g.expiresAtMs,
                bucket: "subscription",
                grantType: g.grantType,
                reason,
                ...(rInput.actorAccountId ? { actorAccountId: rInput.actorAccountId } : {}),
                nowMs: now
              })
              .pipe(Effect.ignore)
          } else {
            yield* creditsRepo
              .grantCredits({
                accountId: billingId,
                grantId: g.grantId,
                amountMicros: g.initialMicros,
                expiresAtMs: g.expiresAtMs,
                bucket: "subscription",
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
          ...(rInput.stripeSubscriptionId
            ? { stripeSubscriptionId: rInput.stripeSubscriptionId.trim() }
            : {}),
          updatedMs: now
        })
        if (rInput.stripeCustomerId && resolvedTeam.length === 0) {
          yield* accountsRepo
            .updateAccountProfile({
              accountId: billingId,
              stripeCustomerId: rInput.stripeCustomerId.trim(),
              updatedMs: now
            })
            .pipe(Effect.ignore)
        }

        const status = yield* getEnrichedSummaryEffect(billingId, now)
        const spec = resolveSubscriptionPlanSpec(rInput.planId)
        yield* Effect.all([
          recordCreditGrantInExplorer(deps.explorerLedger, {
            entryId: `cr_${SUBSCRIPTION_MONTHLY_GRANT_TYPE}_${cleanInvoiceId}`,
            accountId: billingId,
            amountMicros: planned.grantedMonthlyMicros,
            grantType: `stripe_subscription_${rInput.planId}`,
            reason: `Stripe ${spec.label} subscription renewal (${cleanInvoiceId})`,
            nowMs: now
          }),
          recordGrossMarginTreasuryAllocationInExplorer(deps.explorerLedger, {
            anchorSeed: `stripe_invoice:${cleanInvoiceId}`,
            realizedCloudRevenueMicros: spec.monthlyPriceMicros,
            upstreamCogsMicros: rInput.upstreamCogsMicros ?? 0,
            revenueKind: "subscription_invoice",
            policy: deps.treasuryPolicy,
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
      }),

    applySubscriptionStatusWebhook: (stInput) =>
      Effect.gen(function* () {
        const now = stInput.nowMs ?? Date.now()
        const resolvedTeam =
          (stInput.teamId ?? "").trim() || (parseTeamCreditAccountId(stInput.accountId) ?? "")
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
          plan:
            nextSub.status === "cancelled"
              ? "local"
              : subscriptionPlanToAccountPlan(nextSub.planId),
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
