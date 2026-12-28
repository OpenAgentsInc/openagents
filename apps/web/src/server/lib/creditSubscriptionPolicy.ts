/**
 * Subscription Credit Rollover, 3-Bucket `keepGoingOnCredits` Overflow Debit Engine,
 * `usageWindow.gauges[]`, Team `memberSpendCapUsd` (`75%`/`95%`/`100%`, `$0` seat tax),
 * and Usage Aggregation Helpers (`#15123` `M1d`).
 *
 * All monetary values are integer `usd_micros` (`$1.00 = 1_000_000`) with `0` floating-point drift.
 */
import { Effect } from "effect"
import type {
  MemberSpendCapAlert,
  RecurringSubscriptionTier,
  SubscriptionPausedReason,
  SubscriptionPlanId,
  SubscriptionStatus,
  SubscriptionSummary,
  UsageWindowGauge,
  UsageWindowSnapshot
} from "@openagentsinc/shared/billing.ts"
import {
  classifyCreditGrantBucket,
  evaluateStarterGrant,
  formatUsdCredits,
  isNonExpiringGrant,
  isRecurringSubscriptionTier,
  isStarterGrantType,
  normalizeSubscriptionPlanId,
  parseTeamCreditAccountId,
  resolveBillingAccountId,
  resolveSubscriptionPlanSpec,
  SUBSCRIPTION_CYCLE_MS,
  SUBSCRIPTION_MONTHLY_GRANT_TYPE,
  SUBSCRIPTION_ROLLOVER_GRANT_TYPE,
  subscriptionPlanToAccountPlan,
  type CreditLedgerEntrySnapshot,
  type RawAccountBalanceRecord,
  type RawCreditGrantRecord,
  type StarterCreditGrantSnapshot
} from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  recordCreditGrantInExplorer,
  recordGrossMarginTreasuryAllocationInExplorer,
  type TreasuryAllocationPolicyConfig
} from "../explorer/explorerChannel1Hooks.ts"
import type { ExplorerLedgerServiceApi } from "../explorer/ExplorerLedgerService.ts"
import type {
  AccountBillingProfileRecord,
  AccountCreditSummary,
  AccountSubscriptionRecord,
  ApplySubscriptionWebhookResult,
  AutoTopUpTriggerEvent,
  CreditLedgerServiceApi,
  DeductCreditsResult,
  UpdateAccountBillingProfileInput
} from "./creditLedgerTypes.ts"

export const DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS = 10_000_000 as const
export const DEFAULT_AUTO_TOPUP_AMOUNT_MICROS = 25_000_000 as const

export const defaultAccountSubscriptionRecord = (
  accountId: string,
  nowMs: number
): AccountSubscriptionRecord => ({
  accountId,
  planId: "free",
  status: "none",
  stripeCustomerId: null,
  stripeSubscriptionId: null,
  lastPaidInvoiceId: null,
  rolledOverMicros: 0,
  keepGoingOnCredits: false,
  autoTopUpEnabled: false,
  autoTopUpThresholdMicros: DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS,
  autoTopUpAmountMicros: DEFAULT_AUTO_TOPUP_AMOUNT_MICROS,
  pausedReason: null,
  currentPeriodStartMs: null,
  currentPeriodEndMs: null,
  cancelAtPeriodEnd: false,
  updatedMs: nowMs
})

export const hasActiveOrPausedRecurringSubscription = (
  sub: AccountSubscriptionRecord | null | undefined
): boolean => {
  if (!sub) return false
  if (!isRecurringSubscriptionTier(sub.planId)) return false
  return sub.status === "active" || sub.status === "paused"
}

export interface BucketedCreditBreakdown {
  readonly promoRemainingMicros: number
  readonly promoInitialMicros: number
  readonly subscriptionRemainingMicros: number
  readonly subscriptionInitialMicros: number
  readonly paygRemainingMicros: number
  readonly paygInitialMicros: number
  readonly totalActiveMicros: number
  readonly spendableUsdMicros: number
  readonly nearestExpiryMs: number | null
  readonly starterGrant: StarterCreditGrantSnapshot | null
  readonly updatedMs: number
}

export const computeBucketedBalanceBreakdown = (input: {
  readonly balance: RawAccountBalanceRecord | null | undefined
  readonly grants: ReadonlyArray<RawCreditGrantRecord>
  readonly subscription: AccountSubscriptionRecord | null | undefined
  readonly nowMs: number
}): BucketedCreditBreakdown => {
  const { nowMs, subscription } = input
  let promoRemaining = 0
  let promoInitial = 0
  let subRemaining = 0
  let subInitial = 0
  let paygRemaining = 0
  let paygInitial = 0
  let nearestExpiryMs: number | null = null
  let starterGrant: StarterCreditGrantSnapshot | null = null
  let latestUpdatedMs = input.balance?.updatedMs ?? subscription?.updatedMs ?? 0

  for (const grant of input.grants) {
    if (grant.updatedMs > latestUpdatedMs) latestUpdatedMs = grant.updatedMs
    const evaluated = evaluateStarterGrant(grant, nowMs)
    if (isStarterGrantType(grant.grantType) && starterGrant === null && evaluated !== null) {
      starterGrant = evaluated
    }
    if (evaluated === null || evaluated.expired) continue
    const bucket = classifyCreditGrantBucket(grant.grantType, grant.bucket)
    if (bucket === "promo") {
      promoInitial += evaluated.initialMicros
      promoRemaining += evaluated.activeMicros
    } else if (bucket === "subscription") {
      subInitial += evaluated.initialMicros
      subRemaining += evaluated.activeMicros
    } else {
      paygInitial += evaluated.initialMicros
      paygRemaining += evaluated.activeMicros
    }
    if (
      evaluated.activeMicros > 0 &&
      !isNonExpiringGrant(grant) &&
      (nearestExpiryMs === null || evaluated.expiresAtMs < nearestExpiryMs)
    ) {
      nearestExpiryMs = evaluated.expiresAtMs
    }
  }

  if (input.grants.length === 0 && input.balance) {
    const expiry = input.balance.promoNearestExpiryMs
    const isExpired = expiry !== null && nowMs >= expiry
    const activePromo = isExpired ? 0 : Math.max(0, Math.trunc(input.balance.promoMicros))
    return {
      promoRemainingMicros: activePromo,
      promoInitialMicros: activePromo,
      subscriptionRemainingMicros: 0,
      subscriptionInitialMicros: 0,
      paygRemainingMicros: 0,
      paygInitialMicros: 0,
      totalActiveMicros: activePromo,
      spendableUsdMicros: activePromo,
      nearestExpiryMs: expiry,
      starterGrant: null,
      updatedMs: latestUpdatedMs
    }
  }

  if (nearestExpiryMs === null && starterGrant !== null) {
    nearestExpiryMs = starterGrant.expiresAtMs
  }

  const totalActiveMicros = promoRemaining + subRemaining + paygRemaining
  const subPaused =
    subscription !== null &&
    subscription !== undefined &&
    (subscription.pausedReason !== null || subscription.status === "paused")
  const recurringActiveOrPaused = hasActiveOrPausedRecurringSubscription(subscription)
  const paygAllowed = !recurringActiveOrPaused || subscription?.keepGoingOnCredits === true
  const spendableUsdMicros =
    promoRemaining + (subPaused ? 0 : subRemaining) + (paygAllowed ? paygRemaining : 0)

  return {
    promoRemainingMicros: promoRemaining,
    promoInitialMicros: promoInitial,
    subscriptionRemainingMicros: subRemaining,
    subscriptionInitialMicros: subInitial,
    paygRemainingMicros: paygRemaining,
    paygInitialMicros: paygInitial,
    totalActiveMicros,
    spendableUsdMicros,
    nearestExpiryMs,
    starterGrant,
    updatedMs: latestUpdatedMs
  }
}

export const buildSubscriptionSummary = (input: {
  readonly accountId: string
  readonly subscription: AccountSubscriptionRecord | null | undefined
  readonly breakdown: BucketedCreditBreakdown
}): SubscriptionSummary => {
  const sub = input.subscription
  const planId: SubscriptionPlanId = sub?.planId ?? (input.breakdown.paygRemainingMicros > 0 ? "payg" : "free")
  const spec = resolveSubscriptionPlanSpec(planId)
  return {
    planId,
    status: sub?.status ?? "none",
    stripeSubscriptionId: sub?.stripeSubscriptionId ?? null,
    monthlyPriceMicros: spec.monthlyPriceMicros,
    monthlyCreditsMicros: spec.monthlyCreditsMicros,
    rolloverCapMicros: spec.rolloverCapMicros,
    rolledOverMicros: sub?.rolledOverMicros ?? 0,
    subscriptionRemainingMicros: input.breakdown.subscriptionRemainingMicros,
    promoRemainingMicros: input.breakdown.promoRemainingMicros,
    paygRemainingMicros: input.breakdown.paygRemainingMicros,
    spendableUsdMicros: input.breakdown.spendableUsdMicros,
    keepGoingOnCredits: sub?.keepGoingOnCredits ?? false,
    autoTopUpEnabled: sub?.autoTopUpEnabled ?? false,
    pausedReason: sub?.pausedReason ?? null,
    currentPeriodStartMs: sub?.currentPeriodStartMs ?? null,
    currentPeriodEndMs: sub?.currentPeriodEndMs ?? null,
    cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
    includedCloudAgents: spec.includedCloudAgents,
    cloudAgentRamGb: spec.cloudAgentRamGb,
    cloudAgentDiskGb: spec.cloudAgentDiskGb,
    perSeatFeeMicros: 0
  }
}

const computeUsedBps = (usedMicros: number, limitMicros: number | null): number => {
  if (limitMicros === null || limitMicros <= 0) return 0
  const bps = Number((BigInt(Math.max(0, usedMicros)) * 10_000n) / BigInt(limitMicros))
  return Math.min(10_000, Math.max(0, bps))
}

export const buildUsageWindowSnapshot = (input: {
  readonly subscription: AccountSubscriptionRecord | null | undefined
  readonly breakdown: BucketedCreditBreakdown
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly monthSpendUsdMicros?: number | undefined
  readonly memberSpendCapUsdMicros?: number | null | undefined
  readonly memberMonthSpendUsdMicros?: number | undefined
  readonly nowMs: number
}): UsageWindowSnapshot => {
  const { breakdown, subscription } = input
  const gauges: Array<UsageWindowGauge> = []

  // 1. Expiring promo / starter bucket (Bucket 1 in debit order)
  if (breakdown.promoInitialMicros > 0 || breakdown.promoRemainingMicros > 0) {
    const limit = Math.max(breakdown.promoInitialMicros, breakdown.promoRemainingMicros)
    const used = Math.max(0, limit - breakdown.promoRemainingMicros)
    gauges.push({
      id: "promo_expiring",
      label: "Starter credits",
      usedUsdMicros: used,
      limitUsdMicros: limit,
      remainingUsdMicros: breakdown.promoRemainingMicros,
      percentUsedBps: computeUsedBps(used, limit),
      paused: false
    })
  }

  // 2. Monthly subscription + rollover bucket (Bucket 2 in debit order)
  if (
    hasActiveOrPausedRecurringSubscription(subscription) ||
    breakdown.subscriptionInitialMicros > 0 ||
    breakdown.subscriptionRemainingMicros > 0
  ) {
    const spec = resolveSubscriptionPlanSpec(subscription?.planId ?? "free")
    const limit = Math.max(
      spec.monthlyCreditsMicros + (subscription?.rolledOverMicros ?? 0),
      breakdown.subscriptionInitialMicros,
      breakdown.subscriptionRemainingMicros
    )
    const used = Math.max(0, limit - breakdown.subscriptionRemainingMicros)
    const paused =
      subscription !== null &&
      subscription !== undefined &&
      (subscription.pausedReason !== null || subscription.status === "paused")
    gauges.push({
      id: "subscription_included",
      label: "Plan credits",
      usedUsdMicros: used,
      limitUsdMicros: limit,
      remainingUsdMicros: breakdown.subscriptionRemainingMicros,
      percentUsedBps: computeUsedBps(used, limit),
      paused
    })
  }

  // 3. Purchased PAYG overflow bucket (Bucket 3 in debit order)
  if (
    breakdown.paygInitialMicros > 0 ||
    breakdown.paygRemainingMicros > 0 ||
    subscription?.keepGoingOnCredits === true
  ) {
    const limit =
      breakdown.paygInitialMicros > 0
        ? Math.max(breakdown.paygInitialMicros, breakdown.paygRemainingMicros)
        : null
    const used = limit !== null ? Math.max(0, limit - breakdown.paygRemainingMicros) : 0
    const paused =
      hasActiveOrPausedRecurringSubscription(subscription) &&
      subscription?.keepGoingOnCredits !== true
    gauges.push({
      id: "payg_overflow",
      label: "Overflow credits",
      usedUsdMicros: used,
      limitUsdMicros: limit,
      remainingUsdMicros: breakdown.paygRemainingMicros,
      percentUsedBps: computeUsedBps(used, limit),
      paused
    })
  }

  // 4. Optional workspace monthly budget gauge
  if (
    typeof input.monthlyBudgetUsdMicros === "number" &&
    Number.isFinite(input.monthlyBudgetUsdMicros) &&
    input.monthlyBudgetUsdMicros > 0
  ) {
    const limit = Math.trunc(input.monthlyBudgetUsdMicros)
    const used = Math.max(0, Math.trunc(input.monthSpendUsdMicros ?? 0))
    gauges.push({
      id: "workspace_spend_cap",
      label: "Monthly spend cap",
      usedUsdMicros: used,
      limitUsdMicros: limit,
      remainingUsdMicros: Math.max(0, limit - used),
      percentUsedBps: computeUsedBps(used, limit),
      paused: false
    })
  }

  // 5. Optional per-member team spend cap gauge ($0 per-seat headcount tax)
  if (
    typeof input.memberSpendCapUsdMicros === "number" &&
    Number.isFinite(input.memberSpendCapUsdMicros) &&
    input.memberSpendCapUsdMicros > 0
  ) {
    const limit = Math.trunc(input.memberSpendCapUsdMicros)
    const used = Math.max(0, Math.trunc(input.memberMonthSpendUsdMicros ?? 0))
    gauges.push({
      id: "member_spend_cap",
      label: "Member spend cap",
      usedUsdMicros: used,
      limitUsdMicros: limit,
      remainingUsdMicros: Math.max(0, limit - used),
      percentUsedBps: computeUsedBps(used, limit),
      paused: false
    })
  }

  return {
    gauges,
    updatedAtMs: input.nowMs
  }
}

export interface PlannedSubscriptionRenewal {
  readonly nextGrants: Array<RawCreditGrantRecord>
  readonly createdGrants: ReadonlyArray<RawCreditGrantRecord>
  readonly nextSubscription: AccountSubscriptionRecord
  readonly rolledOverMicros: number
  readonly grantedMonthlyMicros: number
  readonly newSubscriptionBucketMicros: number
}

export const planSubscriptionRenewal = (input: {
  readonly existingGrants: ReadonlyArray<RawCreditGrantRecord>
  readonly existingSubscription: AccountSubscriptionRecord | null | undefined
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly invoiceId: string
  readonly planId: RecurringSubscriptionTier
  readonly stripeCustomerId?: string | undefined
  readonly stripeSubscriptionId?: string | undefined
  readonly keepGoingOnCredits?: boolean | undefined
  readonly currentPeriodStartMs?: number | undefined
  readonly currentPeriodEndMs?: number | undefined
  readonly nowMs: number
}): PlannedSubscriptionRenewal => {
  const { nowMs } = input
  const spec = resolveSubscriptionPlanSpec(input.planId)
  const cleanInvoice = input.invoiceId.trim()
  const periodStartMs =
    typeof input.currentPeriodStartMs === "number" && Number.isFinite(input.currentPeriodStartMs)
      ? Math.trunc(input.currentPeriodStartMs)
      : nowMs
  const periodEndMs =
    typeof input.currentPeriodEndMs === "number" &&
    Number.isFinite(input.currentPeriodEndMs) &&
    input.currentPeriodEndMs > periodStartMs
      ? Math.trunc(input.currentPeriodEndMs)
      : Math.max(nowMs, periodStartMs) + SUBSCRIPTION_CYCLE_MS

  const prevSub = input.existingSubscription ?? null
  const canRollCycle = prevSub === null || prevSub.status !== "cancelled"

  // Carry unused subscription credits from the ending billing period (even when `nowMs >= grant.expiresAtMs`!).
  let previousSubRemaining = 0
  const retiredGrants: Array<RawCreditGrantRecord> = input.existingGrants.map((grant) => {
    const bucket = classifyCreditGrantBucket(grant.grantType, grant.bucket)
    if (bucket !== "subscription") return grant
    const rem = Math.max(0, Math.trunc(grant.remainingMicros))
    const eligible =
      rem > 0 &&
      (nowMs < grant.expiresAtMs ||
        (canRollCycle &&
          (grant.expiresAtMs >= periodStartMs ||
            (prevSub?.lastPaidInvoiceId != null && grant.invoiceId === prevSub.lastPaidInvoiceId) ||
            (prevSub?.currentPeriodEndMs != null && grant.expiresAtMs >= prevSub.currentPeriodEndMs))))
    if (eligible) previousSubRemaining += rem
    if (grant.remainingMicros <= 0) return grant
    return { ...grant, remainingMicros: 0, updatedMs: nowMs }
  })

  const rolledOverMicros = Math.min(previousSubRemaining, spec.rolloverCapMicros)
  const grantedMonthlyMicros = spec.monthlyCreditsMicros
  const createdGrants: Array<RawCreditGrantRecord> = []
  const cleanTeam = (input.teamId ?? "").trim()

  if (rolledOverMicros > 0) {
    createdGrants.push({
      grantId: `sub_rollover_${cleanInvoice}`,
      grantType: SUBSCRIPTION_ROLLOVER_GRANT_TYPE,
      bucket: "subscription",
      subscriptionPlanId: input.planId,
      invoiceId: cleanInvoice,
      accountId: input.accountId,
      ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
      githubUserId: "",
      githubLogin: "",
      initialMicros: rolledOverMicros,
      remainingMicros: rolledOverMicros,
      grantedAtMs: nowMs,
      expiresAtMs: periodEndMs,
      updatedMs: nowMs
    })
  }

  createdGrants.push({
    grantId: `sub_monthly_${cleanInvoice}`,
    grantType: SUBSCRIPTION_MONTHLY_GRANT_TYPE,
    bucket: "subscription",
    subscriptionPlanId: input.planId,
    invoiceId: cleanInvoice,
    accountId: input.accountId,
    ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
    githubUserId: "",
    githubLogin: "",
    initialMicros: grantedMonthlyMicros,
    remainingMicros: grantedMonthlyMicros,
    grantedAtMs: nowMs,
    expiresAtMs: periodEndMs,
    updatedMs: nowMs
  })

  const prev = input.existingSubscription ?? defaultAccountSubscriptionRecord(input.accountId, nowMs)
  const nextSubscription: AccountSubscriptionRecord = {
    ...prev,
    accountId: input.accountId,
    planId: input.planId,
    status: "active",
    stripeCustomerId: input.stripeCustomerId?.trim() || prev.stripeCustomerId,
    stripeSubscriptionId: input.stripeSubscriptionId?.trim() || prev.stripeSubscriptionId,
    lastPaidInvoiceId: cleanInvoice,
    rolledOverMicros,
    keepGoingOnCredits:
      input.keepGoingOnCredits !== undefined ? input.keepGoingOnCredits : prev.keepGoingOnCredits,
    pausedReason: null,
    currentPeriodStartMs: periodStartMs,
    currentPeriodEndMs: periodEndMs,
    cancelAtPeriodEnd: false,
    updatedMs: nowMs
  }

  return {
    nextGrants: [...retiredGrants, ...createdGrants],
    createdGrants,
    nextSubscription,
    rolledOverMicros,
    grantedMonthlyMicros,
    newSubscriptionBucketMicros: rolledOverMicros + grantedMonthlyMicros
  }
}

export const applySubscriptionStatusTransition = (input: {
  readonly existingSubscription: AccountSubscriptionRecord | null | undefined
  readonly accountId: string
  readonly eventType:
    | "checkout.session.completed"
    | "customer.subscription.updated"
    | "customer.subscription.deleted"
    | "invoice.payment_failed"
  readonly planId?: SubscriptionPlanId | undefined
  readonly stripeCustomerId?: string | undefined
  readonly stripeSubscriptionId?: string | undefined
  readonly pausedReason?: SubscriptionPausedReason | null | undefined
  readonly keepGoingOnCredits?: boolean | undefined
  readonly cancelAtPeriodEnd?: boolean | undefined
  readonly currentPeriodStartMs?: number | undefined
  readonly currentPeriodEndMs?: number | undefined
  readonly nowMs: number
}): AccountSubscriptionRecord => {
  const prev = input.existingSubscription ?? defaultAccountSubscriptionRecord(input.accountId, input.nowMs)
  const resolvedPlan =
    input.planId !== undefined ? normalizeSubscriptionPlanId(input.planId) : prev.planId

  let status: SubscriptionStatus = prev.status
  let pausedReason: SubscriptionPausedReason | null = prev.pausedReason

  if (input.eventType === "invoice.payment_failed") {
    status = "paused"
    pausedReason = "payment_required"
  } else if (input.eventType === "customer.subscription.deleted") {
    status = "cancelled"
    pausedReason = null
  } else if (input.eventType === "checkout.session.completed") {
    status = isRecurringSubscriptionTier(resolvedPlan) ? "active" : prev.status
    pausedReason = input.pausedReason !== undefined ? input.pausedReason : null
  } else {
    if (input.pausedReason !== undefined) {
      pausedReason = input.pausedReason
      status = pausedReason !== null ? "paused" : "active"
    } else if (prev.status === "none" && isRecurringSubscriptionTier(resolvedPlan)) {
      status = "active"
    }
  }

  return {
    ...prev,
    accountId: input.accountId,
    planId: resolvedPlan,
    status,
    stripeCustomerId: input.stripeCustomerId?.trim() || prev.stripeCustomerId,
    stripeSubscriptionId: input.stripeSubscriptionId?.trim() || prev.stripeSubscriptionId,
    keepGoingOnCredits:
      input.keepGoingOnCredits !== undefined ? input.keepGoingOnCredits : prev.keepGoingOnCredits,
    pausedReason,
    currentPeriodStartMs:
      input.currentPeriodStartMs !== undefined
        ? input.currentPeriodStartMs
        : prev.currentPeriodStartMs,
    currentPeriodEndMs:
      input.currentPeriodEndMs !== undefined ? input.currentPeriodEndMs : prev.currentPeriodEndMs,
    cancelAtPeriodEnd:
      input.cancelAtPeriodEnd !== undefined ? input.cancelAtPeriodEnd : prev.cancelAtPeriodEnd,
    updatedMs: input.nowMs
  }
}

export interface ThreeBucketDebitOutcome {
  readonly blockedByOverflowGate: boolean
  readonly insufficientBalance?: boolean | undefined
  readonly code?: "subscription_credits_exhausted" | "insufficient_credits" | undefined
  readonly status?: 402 | undefined
  readonly message?: string | undefined
  readonly actionableGuidance?: string | undefined
  readonly deductedMicros: number
  readonly promoDebitedMicros: number
  readonly subscriptionDebitedMicros: number
  readonly paygDebitedMicros: number
  readonly nextGrants: Array<RawCreditGrantRecord> | null
}

/**
 * Enforces the strict 3-bucket spend order:
 *   1. Unexpired promo/starter grants (nearest `expiresAtMs` first)
 *   2. Active subscription + rolled-over grants (ONLY when `pausedReason === null`)
 *   3. Purchased PAYG grants (ONLY when account has no active/paused recurring subscription
 *      OR `keepGoingOnCredits === true`; otherwise fails closed with structured `402`!)
 */
export const executeThreeBucketDebit = (input: {
  readonly grants: ReadonlyArray<RawCreditGrantRecord>
  readonly subscription: AccountSubscriptionRecord | null | undefined
  readonly requestedMicros: number
  readonly nowMs: number
  readonly enforceBalance?: boolean | undefined
}): ThreeBucketDebitOutcome => {
  const { grants, nowMs, subscription } = input
  const requested = Math.max(0, Math.trunc(Number.isFinite(input.requestedMicros) ? input.requestedMicros : 0))
  if (requested <= 0) {
    return {
      blockedByOverflowGate: false,
      deductedMicros: 0,
      promoDebitedMicros: 0,
      subscriptionDebitedMicros: 0,
      paygDebitedMicros: 0,
      nextGrants: null
    }
  }

  const subPaused =
    subscription !== null &&
    subscription !== undefined &&
    (subscription.pausedReason !== null || subscription.status === "paused")
  const recurringActiveOrPaused = hasActiveOrPausedRecurringSubscription(subscription)
  const paygAllowed = !recurringActiveOrPaused || subscription?.keepGoingOnCredits === true

  const promoGrants: Array<RawCreditGrantRecord> = []
  const subGrants: Array<RawCreditGrantRecord> = []
  const paygGrants: Array<RawCreditGrantRecord> = []

  let promoAvail = 0
  let subAvail = 0
  let paygAvail = 0

  for (const g of grants) {
    const expired = isNonExpiringGrant(g) ? false : nowMs >= g.expiresAtMs
    if (expired || g.remainingMicros <= 0) continue
    const bucket = classifyCreditGrantBucket(g.grantType, g.bucket)
    if (bucket === "promo") {
      promoGrants.push(g)
      promoAvail += Math.trunc(g.remainingMicros)
    } else if (bucket === "subscription") {
      if (!subPaused) {
        subGrants.push(g)
        subAvail += Math.trunc(g.remainingMicros)
      }
    } else if (paygAllowed) {
      paygGrants.push(g)
      paygAvail += Math.trunc(g.remainingMicros)
    }
  }

  // Atomic 402 overflow gate when recurring plan has `keepGoingOnCredits === false`
  if (recurringActiveOrPaused && !paygAllowed && requested > promoAvail + subAvail) {
    const isPaymentPaused = subscription?.pausedReason === "payment_required"
    return {
      blockedByOverflowGate: true,
      code: "subscription_credits_exhausted",
      status: 402,
      message: isPaymentPaused
        ? "Subscription renewal payment is required and PAYG overflow is off."
        : "Monthly subscription credits are exhausted and PAYG overflow is off.",
      actionableGuidance: isPaymentPaused
        ? "Update your payment method or enable Keep going on credits to use prepaid credits."
        : "Enable Keep going on credits in Billing to spend prepaid PAYG credits or upgrade your plan.",
      deductedMicros: 0,
      promoDebitedMicros: 0,
      subscriptionDebitedMicros: 0,
      paygDebitedMicros: 0,
      nextGrants: null
    }
  }

  if (input.enforceBalance !== false && requested > promoAvail + subAvail + paygAvail) {
    return {
      blockedByOverflowGate: false,
      insufficientBalance: true,
      code: "insufficient_credits",
      status: 402,
      message: "Insufficient USD credits for requested operation.",
      deductedMicros: 0,
      promoDebitedMicros: 0,
      subscriptionDebitedMicros: 0,
      paygDebitedMicros: 0,
      nextGrants: null
    }
  }

  promoGrants.sort((a, b) => a.expiresAtMs - b.expiresAtMs || a.grantedAtMs - b.grantedAtMs)
  subGrants.sort((a, b) => {
    const aRoll = a.grantType === SUBSCRIPTION_ROLLOVER_GRANT_TYPE ? 0 : 1
    const bRoll = b.grantType === SUBSCRIPTION_ROLLOVER_GRANT_TYPE ? 0 : 1
    if (aRoll !== bRoll) return aRoll - bRoll
    return a.expiresAtMs - b.expiresAtMs || a.grantedAtMs - b.grantedAtMs
  })
  paygGrants.sort((a, b) => a.expiresAtMs - b.expiresAtMs || a.grantedAtMs - b.grantedAtMs)

  let remainingToTake = requested
  let promoDebited = 0
  let subDebited = 0
  let paygDebited = 0
  const updatedMap = new Map<string, RawCreditGrantRecord>()

  const drainBucket = (
    bucketGrants: ReadonlyArray<RawCreditGrantRecord>,
    onTake: (taken: number) => void
  ) => {
    for (const grant of bucketGrants) {
      if (remainingToTake <= 0) break
      const avail = Math.max(0, Math.trunc(grant.remainingMicros))
      const take = Math.min(avail, remainingToTake)
      if (take > 0) {
        updatedMap.set(grant.grantId, {
          ...grant,
          remainingMicros: avail - take,
          updatedMs: nowMs
        })
        remainingToTake -= take
        onTake(take)
      }
    }
  }

  drainBucket(promoGrants, (t) => {
    promoDebited += t
  })
  drainBucket(subGrants, (t) => {
    subDebited += t
  })
  drainBucket(paygGrants, (t) => {
    paygDebited += t
  })

  const deductedMicros = promoDebited + subDebited + paygDebited
  const nextGrants =
    updatedMap.size > 0 ? grants.map((g) => updatedMap.get(g.grantId) ?? g) : null

  return {
    blockedByOverflowGate: false,
    deductedMicros,
    promoDebitedMicros: promoDebited,
    subscriptionDebitedMicros: subDebited,
    paygDebitedMicros: paygDebited,
    nextGrants
  }
}

export const utcYearMonthKey = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

export const utcMonthStartMs = (ms: number): number => {
  const d = new Date(ms)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0, 0)
}

export const computeMemberMonthSpendMicros = (input: {
  readonly entries: ReadonlyArray<CreditLedgerEntrySnapshot>
  readonly actorAccountId: string
  readonly monthKey: string
}): number => {
  const cleanActor = input.actorAccountId.trim()
  if (cleanActor.length === 0) return 0
  let sum = 0
  for (const e of input.entries) {
    if (e.kind !== "debit") continue
    if ((e.actorAccountId ?? "").trim() !== cleanActor) continue
    if (utcYearMonthKey(e.createdAtMs) !== input.monthKey) continue
    sum += Math.max(0, Math.trunc(e.amountMicros))
  }
  return sum
}

export const checkAndRecordMemberSpendCap = (input: {
  readonly teamId: string
  readonly actorAccountId: string | null | undefined
  readonly memberSpendCapUsdMicros: number | null | undefined
  readonly existingEntries?: ReadonlyArray<CreditLedgerEntrySnapshot> | undefined
  readonly memberMonthSpendBeforeMicros?: number | undefined
  readonly requestedMicros: number
  readonly nowMs: number
  readonly emittedAlertKeys: Set<string>
  readonly alertsLog: Array<MemberSpendCapAlert>
}): {
  readonly allowed: boolean
  readonly code?: "member_spend_cap_exceeded" | undefined
  readonly status?: 402 | undefined
  readonly message?: string | undefined
  readonly memberMonthSpendBeforeMicros: number
  readonly capMicros: number | null
  readonly newlyEmittedAlerts: Array<MemberSpendCapAlert>
} => {
  const cleanTeam = input.teamId.trim()
  const cleanActor = (input.actorAccountId ?? "").trim()
  const cap =
    typeof input.memberSpendCapUsdMicros === "number" &&
    Number.isFinite(input.memberSpendCapUsdMicros) &&
    input.memberSpendCapUsdMicros > 0
      ? Math.trunc(input.memberSpendCapUsdMicros)
      : null

  if (!cleanTeam || !cleanActor || cap === null || input.requestedMicros <= 0) {
    return {
      allowed: true,
      memberMonthSpendBeforeMicros: 0,
      capMicros: cap,
      newlyEmittedAlerts: []
    }
  }

  const monthKey = utcYearMonthKey(input.nowMs)
  const spentBefore =
    input.memberMonthSpendBeforeMicros !== undefined && Number.isFinite(input.memberMonthSpendBeforeMicros)
      ? Math.max(0, Math.trunc(input.memberMonthSpendBeforeMicros))
      : computeMemberMonthSpendMicros({
          entries: input.existingEntries ?? [],
          actorAccountId: cleanActor,
          monthKey
        })
  const projected = spentBefore + input.requestedMicros
  const newlyEmitted: Array<MemberSpendCapAlert> = []

  const maybeEmit = (thresholdPct: 75 | 95 | 100, spendMicros: number) => {
    const key = `${cleanTeam}:${cleanActor}:${monthKey}:${thresholdPct}`
    if (input.emittedAlertKeys.has(key)) return
    input.emittedAlertKeys.add(key)
    const alert: MemberSpendCapAlert = {
      teamId: cleanTeam,
      actorAccountId: cleanActor,
      monthKey,
      thresholdPct,
      memberMonthSpendUsdMicros: spendMicros,
      memberSpendCapUsdMicros: cap,
      emittedAtMs: input.nowMs
    }
    input.alertsLog.push(alert)
    newlyEmitted.push(alert)
  }

  if (projected > cap) {
    maybeEmit(100, spentBefore)
    return {
      allowed: false,
      code: "member_spend_cap_exceeded",
      status: 402,
      message: `Monthly member spend cap reached (${formatUsdCredits(cap)}). Request a cap increase from a team owner.`,
      memberMonthSpendBeforeMicros: spentBefore,
      capMicros: cap,
      newlyEmittedAlerts: newlyEmitted
    }
  }

  return {
    allowed: true,
    memberMonthSpendBeforeMicros: spentBefore,
    capMicros: cap,
    newlyEmittedAlerts: newlyEmitted
  }
}

export const emitPostDebitMemberSpendThresholdAlerts = (input: {
  readonly teamId: string
  readonly actorAccountId: string | null | undefined
  readonly capMicros: number | null
  readonly memberMonthSpendAfterMicros: number
  readonly nowMs: number
  readonly emittedAlertKeys: Set<string>
  readonly alertsLog: Array<MemberSpendCapAlert>
}): ReadonlyArray<MemberSpendCapAlert> => {
  const cleanTeam = input.teamId.trim()
  const cleanActor = (input.actorAccountId ?? "").trim()
  const cap = input.capMicros
  if (!cleanTeam || !cleanActor || cap === null || cap <= 0) return []

  const monthKey = utcYearMonthKey(input.nowMs)
  const spendBig = BigInt(Math.max(0, Math.trunc(input.memberMonthSpendAfterMicros)))
  const capBig = BigInt(cap)
  const newlyEmitted: Array<MemberSpendCapAlert> = []

  for (const pct of [75, 95] as const) {
    if (spendBig * 100n >= capBig * BigInt(pct)) {
      const key = `${cleanTeam}:${cleanActor}:${monthKey}:${pct}`
      if (!input.emittedAlertKeys.has(key)) {
        input.emittedAlertKeys.add(key)
        const alert: MemberSpendCapAlert = {
          teamId: cleanTeam,
          actorAccountId: cleanActor,
          monthKey,
          thresholdPct: pct,
          memberMonthSpendUsdMicros: Math.max(0, Math.trunc(input.memberMonthSpendAfterMicros)),
          memberSpendCapUsdMicros: cap,
          emittedAtMs: input.nowMs
        }
        input.alertsLog.push(alert)
        newlyEmitted.push(alert)
      }
    }
  }

  return newlyEmitted
}

export interface MemorySubscriptionControllerDeps {
  readonly grantsByAccount: Map<string, Array<RawCreditGrantRecord>>
  readonly balanceByAccount: Map<string, RawAccountBalanceRecord>
  readonly ledgerByAccount: Map<string, Array<CreditLedgerEntrySnapshot>>
  readonly profileByAccount: Map<string, AccountBillingProfileRecord>
  readonly subscriptionByAccount: Map<string, AccountSubscriptionRecord>
  readonly deductedByIdempotencyKey: Map<string, number>
  readonly computeSummary: (accountId: string, nowMs: number) => AccountCreditSummary
  readonly syncBalance: (accountId: string, nowMs: number) => AccountCreditSummary
  readonly appendLedgerEntry: (
    entry: Omit<CreditLedgerEntrySnapshot, "entryId"> & { readonly entryId?: string | undefined }
  ) => void
  readonly nextLedgerSeq: () => number
  readonly enforceBalance?: boolean | undefined
  readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
  readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
  readonly onAutoTopUp?: ((event: AutoTopUpTriggerEvent) => void) | undefined
}

export const createMemorySubscriptionController = (deps: MemorySubscriptionControllerDeps) => {
  const processedWebhookEvents = new Map<string, ApplySubscriptionWebhookResult>()
  const processedInvoiceKeys = new Map<string, ApplySubscriptionWebhookResult>()
  const emittedMemberAlertKeys = new Set<string>()
  const memberAlertsByTeam = new Map<string, Array<MemberSpendCapAlert>>()
  const autoTopUpsByAccount = new Map<string, Array<AutoTopUpTriggerEvent>>()

  const recordAutoTopUp = (
    billingAccountId: string,
    subscription: AccountSubscriptionRecord | null,
    triggerReason: string,
    nowMs: number
  ): AutoTopUpTriggerEvent => {
    const ev: AutoTopUpTriggerEvent = {
      accountId: billingAccountId,
      amountMicros: subscription?.autoTopUpAmountMicros ?? DEFAULT_AUTO_TOPUP_AMOUNT_MICROS,
      thresholdMicros: subscription?.autoTopUpThresholdMicros ?? DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS,
      reason: triggerReason,
      triggeredAtMs: nowMs
    }
    const prevTriggers = autoTopUpsByAccount.get(billingAccountId) ?? []
    autoTopUpsByAccount.set(billingAccountId, [...prevTriggers, ev])
    if (deps.onAutoTopUp) {
      try {
        deps.onAutoTopUp(ev)
      } catch (err) {
        recordNonFatalError("CreditLedgerService", err, "auto-topup-listener")
      }
    }
    return ev
  }

  const executeDeductSync = (
    input: Parameters<CreditLedgerServiceApi["deduct"]>[0]
  ): DeductCreditsResult => {
    const now = input.nowMs ?? Date.now()
    const resolvedTeamId =
      (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
    const billingAccountId = resolveBillingAccountId(input.accountId, resolvedTeamId || undefined)
    const cleanIdem = (input.idempotencyKey ?? "").trim()
    const idemMapKey = cleanIdem.length > 0 ? `${billingAccountId}:${cleanIdem}` : ""
    if (idemMapKey.length > 0 && deps.deductedByIdempotencyKey.has(idemMapKey)) {
      const status = deps.computeSummary(billingAccountId, now)
      return {
        ok: true,
        deductedMicros: 0,
        alreadyDeducted: true,
        balanceUsdMicros: status.balanceUsdMicros,
        spendableUsdMicros: status.spendableUsdMicros,
        nearestExpiryMs: status.nearestExpiryMs
      }
    }
    const cleanActorId =
      input.actorAccountId?.trim() ||
      (resolvedTeamId.length > 0 && parseTeamCreditAccountId(input.accountId) === null
        ? input.accountId.trim()
        : null)
    const requested = Math.max(
      0,
      Math.trunc(Number.isFinite(input.amountMicros) ? input.amountMicros : 0)
    )
    const profile = deps.profileByAccount.get(billingAccountId) ?? null
    const subscription = deps.subscriptionByAccount.get(billingAccountId) ?? null

    if (resolvedTeamId.length > 0) {
      const teamAlerts = memberAlertsByTeam.get(resolvedTeamId) ?? []
      const capCheck = checkAndRecordMemberSpendCap({
        teamId: resolvedTeamId,
        actorAccountId: cleanActorId,
        memberSpendCapUsdMicros: profile?.memberSpendCapUsdMicros ?? null,
        existingEntries: deps.ledgerByAccount.get(billingAccountId) ?? [],
        requestedMicros: requested,
        nowMs: now,
        emittedAlertKeys: emittedMemberAlertKeys,
        alertsLog: teamAlerts
      })
      if (teamAlerts.length > 0) memberAlertsByTeam.set(resolvedTeamId, teamAlerts)
      if (!capCheck.allowed) {
        const status = deps.computeSummary(billingAccountId, now)
        return {
          ok: false,
          status: 402,
          code: capCheck.code,
          errorCode: capCheck.code,
          message: capCheck.message,
          memberSpendAlerts: capCheck.newlyEmittedAlerts,
          memberMonthSpendUsdMicros: capCheck.memberMonthSpendBeforeMicros,
          memberSpendCapUsdMicros: capCheck.capMicros,
          deductedMicros: 0,
          alreadyDeducted: false,
          balanceUsdMicros: status.balanceUsdMicros,
          spendableUsdMicros: status.spendableUsdMicros,
          nearestExpiryMs: status.nearestExpiryMs
        }
      }
    }

    const effectiveEnforce =
      input.allowPartialDrain === true ? false : (input.enforceBalance ?? deps.enforceBalance ?? true)
    const list = deps.grantsByAccount.get(billingAccountId) ?? []
    const debitOutcome = executeThreeBucketDebit({
      grants: list,
      subscription,
      requestedMicros: requested,
      nowMs: now,
      enforceBalance: effectiveEnforce
    })

    if (debitOutcome.blockedByOverflowGate || debitOutcome.insufficientBalance) {
      const autoTopUpEnabled =
        subscription?.autoTopUpEnabled === true || profile?.autoTopUpEnabled === true
      const reason = debitOutcome.code ?? "insufficient_credits"
      const trigger = autoTopUpEnabled
        ? recordAutoTopUp(billingAccountId, subscription, reason, now)
        : null
      const status = deps.computeSummary(billingAccountId, now)
      return {
        ok: false,
        status: 402,
        code: reason,
        errorCode: reason,
        message: debitOutcome.message,
        ...(debitOutcome.actionableGuidance ? { actionableGuidance: debitOutcome.actionableGuidance } : {}),
        ...(debitOutcome.blockedByOverflowGate ? { keepGoingOnCredits: false } : {}),
        pausedReason: subscription?.pausedReason ?? null,
        autoTopUpTriggered: trigger !== null,
        ...(trigger !== null ? { autoTopUpAmountMicros: trigger.amountMicros } : {}),
        deductedMicros: 0,
        alreadyDeducted: false,
        balanceUsdMicros: status.balanceUsdMicros,
        spendableUsdMicros: status.spendableUsdMicros,
        nearestExpiryMs: status.nearestExpiryMs
      }
    }

    if (debitOutcome.nextGrants !== null) {
      deps.grantsByAccount.set(billingAccountId, debitOutcome.nextGrants)
    }

    const deducted = debitOutcome.deductedMicros
    const status = deps.syncBalance(billingAccountId, now)
    const safeInt = (v: number | undefined): number =>
      typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0
    const hasTokens =
      safeInt(input.inputTokens) > 0 ||
      safeInt(input.outputTokens) > 0 ||
      safeInt(input.reasoningTokens) > 0
    const debitEntryId =
      cleanIdem.length > 0
        ? `debit:${billingAccountId}:${cleanIdem}`
        : `debit:${billingAccountId}:${input.turnId || input.reason}:${now}:${deps.nextLedgerSeq()}`
    if (deducted > 0 || hasTokens) {
      if (deducted > 0 && idemMapKey.length > 0) {
        deps.deductedByIdempotencyKey.set(idemMapKey, deducted)
      }
      deps.appendLedgerEntry({
        entryId: debitEntryId,
        accountId: billingAccountId,
        teamId: resolvedTeamId.length > 0 ? resolvedTeamId : null,
        actorAccountId: cleanActorId,
        kind: "debit",
        deltaMicros: -deducted,
        amountMicros: deducted,
        balanceAfterMicros: status.balanceUsdMicros,
        reason: input.reason,
        model: input.model && input.model.trim().length > 0 ? input.model.trim() : null,
        conversationId:
          input.conversationId && input.conversationId.trim().length > 0
            ? input.conversationId.trim()
            : null,
        turnId:
          input.turnId && input.turnId.trim().length > 0
            ? input.turnId.trim()
            : cleanIdem.length > 0
              ? cleanIdem
              : null,
        grantId: null,
        stopReason:
          input.stopReason && input.stopReason.trim().length > 0 ? input.stopReason.trim() : null,
        inputTokens: safeInt(input.inputTokens),
        outputTokens: safeInt(input.outputTokens),
        cachedTokens: safeInt(input.cachedTokens),
        reasoningTokens: safeInt(input.reasoningTokens),
        createdAtMs: now
      })
    }

    let emittedAlerts: ReadonlyArray<MemberSpendCapAlert> = []
    let memberMonthAfter: number | undefined
    const capMicros = profile?.memberSpendCapUsdMicros ?? null
    if (resolvedTeamId.length > 0 && cleanActorId && capMicros !== null && capMicros > 0) {
      memberMonthAfter = computeMemberMonthSpendMicros({
        entries: deps.ledgerByAccount.get(billingAccountId) ?? [],
        actorAccountId: cleanActorId,
        monthKey: utcYearMonthKey(now)
      })
      const teamAlerts = memberAlertsByTeam.get(resolvedTeamId) ?? []
      emittedAlerts = emitPostDebitMemberSpendThresholdAlerts({
        teamId: resolvedTeamId,
        actorAccountId: cleanActorId,
        capMicros,
        memberMonthSpendAfterMicros: memberMonthAfter,
        nowMs: now,
        emittedAlertKeys: emittedMemberAlertKeys,
        alertsLog: teamAlerts
      })
      if (teamAlerts.length > 0) memberAlertsByTeam.set(resolvedTeamId, teamAlerts)
    }

    const autoTopUpEnabled =
      subscription?.autoTopUpEnabled === true || profile?.autoTopUpEnabled === true
    const threshold = subscription?.autoTopUpThresholdMicros ?? DEFAULT_AUTO_TOPUP_THRESHOLD_MICROS
    const trigger =
      autoTopUpEnabled &&
      deducted > 0 &&
      (status.spendableUsdMicros ?? status.balanceUsdMicros) < threshold
        ? recordAutoTopUp(billingAccountId, subscription, "low_spendable_balance", now)
        : null

    return {
      ok: true,
      deductedMicros: deducted,
      alreadyDeducted: false,
      debitedByBucket: {
        promoMicros: debitOutcome.promoDebitedMicros,
        subscriptionMicros: debitOutcome.subscriptionDebitedMicros,
        paygMicros: debitOutcome.paygDebitedMicros
      },
      ...(emittedAlerts.length > 0 ? { memberSpendAlerts: emittedAlerts } : {}),
      ...(memberMonthAfter !== undefined
        ? {
            memberMonthSpendUsdMicros: memberMonthAfter,
            memberSpendCapUsdMicros: capMicros
          }
        : {}),
      ...(trigger !== null
        ? {
            autoTopUpTriggered: true,
            autoTopUpAmountMicros: trigger.amountMicros
          }
        : {}),
      balanceUsdMicros: status.balanceUsdMicros,
      spendableUsdMicros: status.spendableUsdMicros,
      nearestExpiryMs: status.nearestExpiryMs
    }
  }

  const updateAccountProfileSync = (input: UpdateAccountBillingProfileInput): AccountBillingProfileRecord => {
    const clean = input.accountId.trim()
    const now = input.updatedMs ?? Date.now()
    const prev = deps.profileByAccount.get(clean)
    const next: AccountBillingProfileRecord = {
      ...(prev ?? { accountId: clean, updatedMs: now }),
      accountId: clean,
      ...(input.email !== undefined ? { email: input.email } : {}),
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.plan !== undefined ? { plan: input.plan } : {}),
      ...(input.subscriptionPlanId !== undefined
        ? { subscriptionPlanId: input.subscriptionPlanId, plan: subscriptionPlanToAccountPlan(input.subscriptionPlanId) }
        : {}),
      ...(input.keepGoingOnCredits !== undefined ? { keepGoingOnCredits: input.keepGoingOnCredits } : {}),
      ...(input.autoTopUpEnabled !== undefined ? { autoTopUpEnabled: input.autoTopUpEnabled } : {}),
      ...(input.pausedReason !== undefined ? { pausedReason: input.pausedReason } : {}),
      ...(input.memberSpendCapUsdMicros !== undefined ? { memberSpendCapUsdMicros: input.memberSpendCapUsdMicros } : {}),
      ...(input.billingEmail !== undefined ? { billingEmail: input.billingEmail } : {}),
      ...(input.billingAddress !== undefined ? { billingAddress: input.billingAddress } : {}),
      ...(input.stripeCustomerId !== undefined ? { stripeCustomerId: input.stripeCustomerId } : {}),
      ...(input.stripeSubscriptionId !== undefined ? { stripeSubscriptionId: input.stripeSubscriptionId } : {}),
      ...(input.monthlyBudgetUsdMicros !== undefined ? { monthlyBudgetUsdMicros: input.monthlyBudgetUsdMicros } : {}),
      ...(input.zdrPreferred !== undefined ? { zdrPreferred: input.zdrPreferred } : {}),
      ...(input.encryptionTier !== undefined ? { encryptionTier: input.encryptionTier } : {}),
      ...(input.offlineSyncPreference !== undefined ? { offlineSyncPreference: input.offlineSyncPreference } : {}),
      ...(input.promptCacheMode !== undefined ? { promptCacheMode: input.promptCacheMode } : {}),
      updatedMs: now
    }
    deps.profileByAccount.set(clean, next)
    if (input.keepGoingOnCredits !== undefined || input.autoTopUpEnabled !== undefined || input.subscriptionPlanId !== undefined) {
      const prevSub = deps.subscriptionByAccount.get(clean) ?? defaultAccountSubscriptionRecord(clean, now)
      const isPaidSub =
        input.subscriptionPlanId !== undefined &&
        (isRecurringSubscriptionTier(input.subscriptionPlanId) || input.subscriptionPlanId === "enterprise")
      deps.subscriptionByAccount.set(clean, {
        ...prevSub,
        ...(input.subscriptionPlanId !== undefined
          ? { planId: input.subscriptionPlanId, status: isPaidSub && prevSub.status === "none" ? "active" : prevSub.status }
          : {}),
        ...(input.keepGoingOnCredits !== undefined ? { keepGoingOnCredits: input.keepGoingOnCredits } : {}),
        ...(input.autoTopUpEnabled !== undefined ? { autoTopUpEnabled: input.autoTopUpEnabled } : {}),
        updatedMs: now
      })
    }
    return next
  }

  return {
    executeDeductSync,
    updateAccountProfile: (input: UpdateAccountBillingProfileInput) =>
      Effect.sync(() => updateAccountProfileSync(input)),

    getSubscriptionState: (accountId: string, nowMs?: number) =>
      Effect.sync(() => {
        const clean = accountId.trim()
        const now = nowMs ?? Date.now()
        const summary = deps.computeSummary(clean, now)
        return (
          summary.subscription ??
          buildSubscriptionSummary({
            accountId: clean,
            subscription: deps.subscriptionByAccount.get(clean) ?? null,
            breakdown: computeBucketedBalanceBreakdown({
              balance: deps.balanceByAccount.get(clean) ?? null,
              grants: deps.grantsByAccount.get(clean) ?? [],
              subscription: deps.subscriptionByAccount.get(clean) ?? null,
              nowMs: now
            })
          })
        )
      }),

    updateSubscriptionSettings: (
      input: Parameters<NonNullable<CreditLedgerServiceApi["updateSubscriptionSettings"]>>[0]
    ) =>
      Effect.sync(() => {
        const now = input.nowMs ?? Date.now()
        const billingId = resolveBillingAccountId(input.accountId, input.teamId)
        const prevSub =
          deps.subscriptionByAccount.get(billingId) ??
          defaultAccountSubscriptionRecord(billingId, now)
        const nextSub: AccountSubscriptionRecord = {
          ...prevSub,
          ...(input.planId !== undefined ? { planId: normalizeSubscriptionPlanId(input.planId) } : {}),
          ...(input.keepGoingOnCredits !== undefined
            ? { keepGoingOnCredits: input.keepGoingOnCredits }
            : {}),
          ...(input.autoTopUpEnabled !== undefined
            ? { autoTopUpEnabled: input.autoTopUpEnabled }
            : {}),
          ...(input.autoTopUpThresholdMicros !== undefined
            ? { autoTopUpThresholdMicros: Math.max(0, Math.trunc(input.autoTopUpThresholdMicros)) }
            : {}),
          ...(input.autoTopUpAmountMicros !== undefined
            ? { autoTopUpAmountMicros: Math.max(0, Math.trunc(input.autoTopUpAmountMicros)) }
            : {}),
          updatedMs: now
        }
        deps.subscriptionByAccount.set(billingId, nextSub)
        const prevProf = deps.profileByAccount.get(billingId) ?? {
          accountId: billingId,
          updatedMs: now
        }
        deps.profileByAccount.set(billingId, {
          ...prevProf,
          ...(input.planId !== undefined
            ? {
                subscriptionPlanId: nextSub.planId,
                plan: subscriptionPlanToAccountPlan(nextSub.planId)
              }
            : {}),
          keepGoingOnCredits: nextSub.keepGoingOnCredits,
          autoTopUpEnabled: nextSub.autoTopUpEnabled,
          ...(input.memberSpendCapUsdMicros !== undefined
            ? { memberSpendCapUsdMicros: input.memberSpendCapUsdMicros }
            : {}),
          updatedMs: now
        })
        return deps.computeSummary(billingId, now).subscription!
      }),

    applySubscriptionRenewalWebhook: (
      input: Parameters<NonNullable<CreditLedgerServiceApi["applySubscriptionRenewalWebhook"]>>[0]
    ) =>
      Effect.sync((): ApplySubscriptionWebhookResult => {
        const now = input.nowMs ?? Date.now()
        const resolvedTeam =
          (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
        const billingId = resolveBillingAccountId(input.accountId, resolvedTeam || undefined)
        const cleanEventId = input.eventId.trim()
        const cleanInvoiceId = input.invoiceId.trim()
        const invoiceKey = `${billingId}:${cleanInvoiceId}`

        const cached =
          (cleanEventId ? processedWebhookEvents.get(cleanEventId) : undefined) ??
          (cleanInvoiceId ? processedInvoiceKeys.get(invoiceKey) : undefined)
        if (cached) {
          return {
            ...cached,
            idempotentReplay: true,
            status: deps.computeSummary(billingId, now)
          }
        }
        if (!billingId || !cleanInvoiceId) {
          return {
            ok: false,
            idempotentReplay: false,
            eventId: cleanEventId,
            eventType: "invoice.paid",
            accountId: billingId,
            planId: input.planId,
            rolledOverMicros: 0,
            grantedMonthlyMicros: 0,
            newSubscriptionBucketMicros: 0,
            pausedReason: null,
            status: deps.computeSummary(billingId, now),
            code: "invalid_renewal_input",
            message: "accountId and invoiceId are required for subscription renewal."
          }
        }

        const planned = planSubscriptionRenewal({
          existingGrants: deps.grantsByAccount.get(billingId) ?? [],
          existingSubscription: deps.subscriptionByAccount.get(billingId) ?? null,
          accountId: billingId,
          ...(resolvedTeam ? { teamId: resolvedTeam } : {}),
          invoiceId: cleanInvoiceId,
          planId: input.planId,
          stripeCustomerId: input.stripeCustomerId,
          stripeSubscriptionId: input.stripeSubscriptionId,
          keepGoingOnCredits: input.keepGoingOnCredits,
          currentPeriodStartMs: input.currentPeriodStartMs,
          currentPeriodEndMs: input.currentPeriodEndMs,
          nowMs: now
        })

        deps.grantsByAccount.set(billingId, planned.nextGrants)
        deps.subscriptionByAccount.set(billingId, planned.nextSubscription)
        const prevProf = deps.profileByAccount.get(billingId) ?? {
          accountId: billingId,
          updatedMs: now
        }
        deps.profileByAccount.set(billingId, {
          ...prevProf,
          plan: "pro",
          subscriptionPlanId: input.planId,
          keepGoingOnCredits: planned.nextSubscription.keepGoingOnCredits,
          pausedReason: null,
          ...(input.stripeCustomerId ? { stripeCustomerId: input.stripeCustomerId.trim() } : {}),
          ...(input.stripeSubscriptionId
            ? { stripeSubscriptionId: input.stripeSubscriptionId.trim() }
            : {}),
          updatedMs: now
        })

        const status = deps.syncBalance(billingId, now)
        const label = resolveSubscriptionPlanSpec(input.planId).label
        for (const g of planned.createdGrants) {
          deps.appendLedgerEntry({
            entryId: `cr_${g.grantId}`,
            accountId: billingId,
            teamId: resolvedTeam.length > 0 ? resolvedTeam : null,
            actorAccountId: input.actorAccountId?.trim() || null,
            kind: "grant",
            deltaMicros: g.initialMicros,
            amountMicros: g.initialMicros,
            balanceAfterMicros: status.balanceUsdMicros,
            reason:
              g.grantType === SUBSCRIPTION_ROLLOVER_GRANT_TYPE
                ? `${label} rollover credits (${cleanInvoiceId})`
                : `${label} monthly credits (${cleanInvoiceId})`,
            model: null,
            conversationId: null,
            turnId: null,
            grantId: g.grantId,
            stopReason: null,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            reasoningTokens: 0,
            createdAtMs: now
          })
        }

        const result: ApplySubscriptionWebhookResult = {
          ok: true,
          idempotentReplay: false,
          eventId: cleanEventId,
          eventType: "invoice.paid",
          accountId: billingId,
          planId: input.planId,
          rolledOverMicros: planned.rolledOverMicros,
          grantedMonthlyMicros: planned.grantedMonthlyMicros,
          newSubscriptionBucketMicros: planned.newSubscriptionBucketMicros,
          pausedReason: null,
          status
        }
        if (cleanEventId) processedWebhookEvents.set(cleanEventId, result)
        processedInvoiceKeys.set(invoiceKey, result)
        return result
      }).pipe(
        Effect.tap((res) => {
          if (!res.ok || res.idempotentReplay) return Effect.void
          const spec = resolveSubscriptionPlanSpec(input.planId)
          const now = input.nowMs ?? Date.now()
          const prof = deps.profileByAccount.get(res.accountId)
          return Effect.all([
            recordCreditGrantInExplorer(deps.explorerLedger, {
              entryId: `cr_sub_monthly_${input.invoiceId.trim()}`,
              accountId: res.accountId,
              amountMicros: res.grantedMonthlyMicros,
              grantType: `stripe_subscription_${input.planId}`,
              reason: `Stripe ${spec.label} subscription renewal (${input.invoiceId.trim()})`,
              nowMs: now,
              profile: prof
            }),
            recordGrossMarginTreasuryAllocationInExplorer(deps.explorerLedger, {
              anchorSeed: `stripe_invoice:${input.invoiceId.trim()}`,
              realizedCloudRevenueMicros: spec.monthlyPriceMicros,
              upstreamCogsMicros: input.upstreamCogsMicros ?? 0,
              revenueKind: "subscription_invoice",
              policy: deps.treasuryPolicy,
              nowMs: now,
              buyerAccountId: res.accountId,
              buyerProfile: prof,
              periodLabel: `${spec.label} subscription margin (${input.invoiceId.trim()})`,
              sourceProofRef: `cr_sub_monthly_${input.invoiceId.trim()}`
            })
          ]).pipe(Effect.asVoid)
        })
      ),

    applySubscriptionStatusWebhook: (
      input: Parameters<NonNullable<CreditLedgerServiceApi["applySubscriptionStatusWebhook"]>>[0]
    ) =>
      Effect.sync((): ApplySubscriptionWebhookResult => {
        const now = input.nowMs ?? Date.now()
        const resolvedTeam =
          (input.teamId ?? "").trim() || (parseTeamCreditAccountId(input.accountId) ?? "")
        const billingId = resolveBillingAccountId(input.accountId, resolvedTeam || undefined)
        const cleanEventId = input.eventId.trim()
        if (cleanEventId && processedWebhookEvents.has(cleanEventId)) {
          const cached = processedWebhookEvents.get(cleanEventId)!
          return {
            ...cached,
            idempotentReplay: true,
            status: deps.computeSummary(billingId, now)
          }
        }
        const nextSub = applySubscriptionStatusTransition({
          existingSubscription: deps.subscriptionByAccount.get(billingId) ?? null,
          accountId: billingId,
          eventType: input.eventType,
          planId: input.planId,
          stripeCustomerId: input.stripeCustomerId,
          stripeSubscriptionId: input.stripeSubscriptionId,
          pausedReason: input.pausedReason,
          keepGoingOnCredits: input.keepGoingOnCredits,
          cancelAtPeriodEnd: input.cancelAtPeriodEnd,
          currentPeriodStartMs: input.currentPeriodStartMs,
          currentPeriodEndMs: input.currentPeriodEndMs,
          nowMs: now
        })
        deps.subscriptionByAccount.set(billingId, nextSub)
        const prevProf = deps.profileByAccount.get(billingId) ?? {
          accountId: billingId,
          updatedMs: now
        }
        deps.profileByAccount.set(billingId, {
          ...prevProf,
          plan:
            nextSub.status === "cancelled"
              ? "local"
              : subscriptionPlanToAccountPlan(nextSub.planId),
          subscriptionPlanId: nextSub.planId,
          keepGoingOnCredits: nextSub.keepGoingOnCredits,
          pausedReason: nextSub.pausedReason,
          ...(input.stripeCustomerId ? { stripeCustomerId: input.stripeCustomerId.trim() } : {}),
          ...(input.stripeSubscriptionId
            ? { stripeSubscriptionId: input.stripeSubscriptionId.trim() }
            : {}),
          updatedMs: now
        })
        const status = deps.syncBalance(billingId, now)
        const result: ApplySubscriptionWebhookResult = {
          ok: true,
          idempotentReplay: false,
          eventId: cleanEventId,
          eventType: input.eventType,
          accountId: billingId,
          planId: nextSub.planId,
          rolledOverMicros: nextSub.rolledOverMicros,
          grantedMonthlyMicros: 0,
          newSubscriptionBucketMicros: status.subscriptionRemainingMicros ?? 0,
          pausedReason: nextSub.pausedReason,
          status
        }
        if (cleanEventId) processedWebhookEvents.set(cleanEventId, result)
        return result
      }),

    listMemberSpendAlerts: (teamId: string) =>
      Effect.sync(() => [...(memberAlertsByTeam.get(teamId.trim()) ?? [])]),

    listAutoTopUpTriggers: (accountId: string) =>
      Effect.sync(() => [...(autoTopUpsByAccount.get(accountId.trim()) ?? [])])
  }
}
