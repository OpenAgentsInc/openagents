// Firm reason: 1 (Idempotent Stripe recurring subscription checkout, rollover webhooks, pausedReason, and overflow settings #15123).
import { Config, ConfigProvider, Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  isRecurringSubscriptionTier,
  normalizeSubscriptionPlanId,
  PAYG_NEVER_EXPIRES_AT_MS,
  RecurringSubscriptionTierSchema,
  resolveBillingAccountId,
  resolveSubscriptionPlanSpec,
  SubscriptionPlanIdSchema,
  teamCreditAccountId,
  USD_MICROS_PER_DOLLAR,
  type RecurringSubscriptionTier,
  type SubscriptionPausedReason,
  type SubscriptionPlanId
} from "@openagentsinc/shared/credits.ts"
import { Auth, AuthError } from "../Auth.ts"
import {
  CreditLedgerService,
  type CreditLedgerServiceApi
} from "../CreditLedgerService.ts"
import { effectFetchText } from "../http/effectHttp.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const readOptCfg = (name: string, fallback = "") =>
  Effect.suspend(() =>
    Config.withDefault(Config.String(name), fallback).parse(ConfigProvider.fromEnv())
  ).pipe(Effect.orElseSucceed(() => fallback))

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

export const ROUTE_CREATE_SUBSCRIPTION_CHECKOUT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/billing/subscription/checkout",
  authScope: "authenticated",
  summary:
    "Create a Stripe recurring Checkout session for Plus ($20), Super ($100), or Ultra ($200) monthly plans ($0 seat tax)"
}

export const ROUTE_PATCH_SUBSCRIPTION_SETTINGS: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/billing/subscription",
  authScope: "authenticated",
  summary:
    "Update subscription overflow toggle (keepGoingOnCredits), autoTopUpEnabled, and team memberSpendCapUsd"
}

export const ROUTE_STRIPE_SUBSCRIPTION_WEBHOOK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/stripe-subscriptions",
  authScope: "public",
  summary:
    "Verify HMAC-SHA256 Stripe-Signature and idempotently process recurring subscription lifecycle & rollover events"
}

export const STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_CREATE_SUBSCRIPTION_CHECKOUT,
  ROUTE_PATCH_SUBSCRIPTION_SETTINGS,
  ROUTE_STRIPE_SUBSCRIPTION_WEBHOOK
]

export interface StripeSubscriptionCatalogIds {
  readonly subscriptionProductId?: string | undefined
  readonly tierPriceIds?: Partial<Record<RecurringSubscriptionTier, string>> | undefined
}

export const resolveStripeSubscriptionCatalogFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): StripeSubscriptionCatalogIds => {
  const subscriptionProductId =
    (env["OA_STRIPE_PRODUCT_SUBSCRIPTION_ID"] ?? "").trim() || undefined
  const plusPrice = (env["OA_STRIPE_PRICE_PLUS_MONTHLY_ID"] ?? "").trim()
  const superPrice = (env["OA_STRIPE_PRICE_SUPER_MONTHLY_ID"] ?? "").trim()
  const ultraPrice = (env["OA_STRIPE_PRICE_ULTRA_MONTHLY_ID"] ?? "").trim()
  const tierPriceIds: Partial<Record<RecurringSubscriptionTier, string>> = {
    ...(plusPrice.length > 0 ? { plus: plusPrice } : {}),
    ...(superPrice.length > 0 ? { super: superPrice } : {}),
    ...(ultraPrice.length > 0 ? { ultra: ultraPrice } : {})
  }
  return {
    ...(subscriptionProductId ? { subscriptionProductId } : {}),
    ...(Object.keys(tierPriceIds).length > 0 ? { tierPriceIds } : {})
  }
}

export const readStripeSubscriptionCatalogEffect = Effect.gen(function* () {
  const prod = (yield* readOptCfg("OA_STRIPE_PRODUCT_SUBSCRIPTION_ID")).trim()
  const pPlus = (yield* readOptCfg("OA_STRIPE_PRICE_PLUS_MONTHLY_ID")).trim()
  const pSuper = (yield* readOptCfg("OA_STRIPE_PRICE_SUPER_MONTHLY_ID")).trim()
  const pUltra = (yield* readOptCfg("OA_STRIPE_PRICE_ULTRA_MONTHLY_ID")).trim()
  return resolveStripeSubscriptionCatalogFromEnv({
    OA_STRIPE_PRODUCT_SUBSCRIPTION_ID: prod,
    OA_STRIPE_PRICE_PLUS_MONTHLY_ID: pPlus,
    OA_STRIPE_PRICE_SUPER_MONTHLY_ID: pSuper,
    OA_STRIPE_PRICE_ULTRA_MONTHLY_ID: pUltra
  })
})

export const buildStripeSubscriptionCheckoutFormBody = (input: {
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly actorAccountId?: string | undefined
  readonly email?: string | undefined
  readonly stripeCustomerId?: string | undefined
  readonly planId: RecurringSubscriptionTier
  readonly keepGoingOnCredits?: boolean | undefined
  readonly successUrl: string
  readonly cancelUrl: string
  readonly catalog?: StripeSubscriptionCatalogIds | undefined
}): URLSearchParams => {
  const spec = resolveSubscriptionPlanSpec(input.planId)
  const unitAmountCents = spec.monthlyPriceUsd * 100
  const cleanTeamId = (input.teamId ?? "").trim()
  const billingAccountId = resolveBillingAccountId(input.accountId, cleanTeamId || undefined)
  const keepGoingFlag = input.keepGoingOnCredits === true ? "true" : "false"

  const params = new URLSearchParams()
  params.set("mode", "subscription")
  params.set("success_url", input.successUrl)
  params.set("cancel_url", input.cancelUrl)
  params.set("client_reference_id", billingAccountId)
  if (input.stripeCustomerId && input.stripeCustomerId.trim().length > 0) {
    params.set("customer", input.stripeCustomerId.trim())
  } else if (input.email && input.email.trim().length > 0) {
    params.set("customer_email", input.email.trim())
  }

  const presetPriceId = input.catalog?.tierPriceIds?.[input.planId]?.trim()
  const productId = input.catalog?.subscriptionProductId?.trim()
  if (presetPriceId && presetPriceId.length > 0) {
    params.set("line_items[0][price]", presetPriceId)
    params.set("line_items[0][quantity]", "1")
  } else if (productId && productId.length > 0) {
    params.set("line_items[0][price_data][currency]", "usd")
    params.set("line_items[0][price_data][unit_amount]", String(unitAmountCents))
    params.set("line_items[0][price_data][recurring][interval]", "month")
    params.set("line_items[0][price_data][product]", productId)
    params.set("line_items[0][quantity]", "1")
  } else {
    params.set("line_items[0][price_data][currency]", "usd")
    params.set("line_items[0][price_data][unit_amount]", String(unitAmountCents))
    params.set("line_items[0][price_data][recurring][interval]", "month")
    params.set(
      "line_items[0][price_data][product_data][name]",
      `OpenAgents ${spec.label} ($${spec.monthlyPriceUsd}/mo, $${spec.monthlyCreditsUsd} USD credits)`
    )
    params.set("line_items[0][quantity]", "1")
  }

  params.set("metadata[grantType]", "stripe_subscription")
  params.set("metadata[subscriptionPlan]", input.planId)
  params.set("metadata[accountId]", billingAccountId)
  params.set("metadata[keepGoingOnCredits]", keepGoingFlag)
  params.set("metadata[monthlyCreditsMicros]", String(spec.monthlyCreditsMicros))
  params.set("metadata[rolloverCapMicros]", String(spec.rolloverCapMicros))
  params.set("subscription_data[metadata][accountId]", billingAccountId)
  params.set("subscription_data[metadata][subscriptionPlan]", input.planId)
  params.set("subscription_data[metadata][keepGoingOnCredits]", keepGoingFlag)
  if (cleanTeamId.length > 0) {
    params.set("metadata[teamId]", cleanTeamId)
    params.set("subscription_data[metadata][teamId]", cleanTeamId)
    if (input.actorAccountId && input.actorAccountId.trim().length > 0) {
      params.set("metadata[actorAccountId]", input.actorAccountId.trim())
      params.set("subscription_data[metadata][actorAccountId]", input.actorAccountId.trim())
    }
  }
  return params
}

const asRecord = (val: unknown): Record<string, unknown> =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

const readStr = (rec: Record<string, unknown>, key: string): string =>
  typeof rec[key] === "string" ? (rec[key] as string).trim() : ""

const readBoolOpt = (rec: Record<string, unknown>, key: string): boolean | undefined => {
  const raw = rec[key]
  if (typeof raw === "boolean") return raw
  if (typeof raw === "string") {
    const clean = raw.trim().toLowerCase()
    if (clean === "true" || clean === "1") return true
    if (clean === "false" || clean === "0") return false
  }
  return undefined
}

const inferTierFromPriceOrCents = (
  priceId: string,
  amountCents: number,
  catalog?: StripeSubscriptionCatalogIds | undefined
): RecurringSubscriptionTier | null => {
  const cleanPrice = priceId.trim()
  if (cleanPrice.length > 0 && catalog?.tierPriceIds) {
    for (const tier of ["plus", "super", "ultra"] as const) {
      if (catalog.tierPriceIds[tier]?.trim() === cleanPrice) return tier
    }
  }
  if (cleanPrice.toLowerCase().includes("ultra") || amountCents === 20_000) return "ultra"
  if (cleanPrice.toLowerCase().includes("super") || amountCents === 10_000) return "super"
  if (cleanPrice.toLowerCase().includes("plus") || amountCents === 2_000) return "plus"
  return null
}

const extractMergedStripeMetadata = (dataObj: Record<string, unknown>): Record<string, unknown> => {
  const topMeta = asRecord(dataObj["metadata"])
  const subDetailsMeta = asRecord(asRecord(dataObj["subscription_details"])["metadata"])
  const linesObj = asRecord(dataObj["lines"])
  const linesArr = Array.isArray(linesObj["data"]) ? linesObj["data"] : []
  const firstLine = linesArr.length > 0 ? asRecord(linesArr[0]) : {}
  const lineMeta = asRecord(firstLine["metadata"])
  return {
    ...lineMeta,
    ...subDetailsMeta,
    ...topMeta
  }
}

const extractFirstPriceAndCents = (dataObj: Record<string, unknown>): {
  readonly priceId: string
  readonly amountCents: number
} => {
  const linesObj = asRecord(dataObj["lines"])
  const linesArr = Array.isArray(linesObj["data"]) ? linesObj["data"] : []
  const itemsObj = asRecord(dataObj["items"])
  const itemsArr = Array.isArray(itemsObj["data"]) ? itemsObj["data"] : []
  const firstEntry = asRecord(linesArr[0] ?? itemsArr[0])
  const priceObj = asRecord(firstEntry["price"])
  const priceId = readStr(priceObj, "id") || readStr(asRecord(firstEntry["plan"]), "id")
  const rawPaid = Number(
    dataObj["amount_paid"] ??
      dataObj["amount_due"] ??
      dataObj["amount_total"] ??
      priceObj["unit_amount"] ??
      0
  )
  return {
    priceId,
    amountCents: Number.isFinite(rawPaid) && rawPaid > 0 ? Math.trunc(rawPaid) : 0
  }
}

export const SUPPORTED_STRIPE_SUBSCRIPTION_EVENTS = new Set<string>([
  "checkout.session.completed",
  "invoice.paid",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed"
])

export const processVerifiedStripeWebhookEvent = (input: {
  readonly event: Record<string, unknown>
  readonly creditLedger: CreditLedgerServiceApi
  readonly catalog?: StripeSubscriptionCatalogIds | undefined
  readonly nowMs?: number | undefined
}): Effect.Effect<{ readonly status: number; readonly body: Record<string, unknown> }> =>
  Effect.gen(function* () {
    const now = input.nowMs ?? Date.now()
    const eventId = readStr(input.event, "id")
    const eventType = readStr(input.event, "type")
    const dataObj = asRecord(asRecord(input.event["data"])["object"])
    const meta = extractMergedStripeMetadata(dataObj)
    const rawTeamId = readStr(meta, "teamId")
    const rawActorId = readStr(meta, "actorAccountId")
    const rawAccountId =
      readStr(meta, "accountId") || readStr(dataObj, "client_reference_id")
    const billingAccountId =
      rawTeamId.length > 0
        ? teamCreditAccountId(rawTeamId)
        : rawAccountId
    const stripeCustomerId = readStr(dataObj, "customer")
    const keepGoingOpt = readBoolOpt(meta, "keepGoingOnCredits")
    const rawPlanMeta = readStr(meta, "subscriptionPlan") || readStr(meta, "planId")
    const { amountCents, priceId } = extractFirstPriceAndCents(dataObj)
    const inferredRecurringTier = isRecurringSubscriptionTier(rawPlanMeta)
      ? rawPlanMeta
      : inferTierFromPriceOrCents(priceId, amountCents, input.catalog)

    // 1. checkout.session.completed (handles both one-time PAYG topups AND recurring subscriptions)
    if (eventType === "checkout.session.completed") {
      const mode = readStr(dataObj, "mode")
      const grantType = readStr(meta, "grantType")
      const isSubSession =
        mode === "subscription" ||
        grantType === "stripe_subscription" ||
        inferredRecurringTier !== null

      if (isSubSession) {
        if (!billingAccountId || !inferredRecurringTier) {
          return {
            status: 400,
            body: {
              error: "Missing accountId or recurring plan tier in subscription checkout metadata.",
              code: "invalid_metadata"
            }
          }
        }
        const subId = readStr(dataObj, "subscription")
        const invoiceId = readStr(dataObj, "invoice")
        const paymentStatus = readStr(dataObj, "payment_status")

        if (input.creditLedger.applySubscriptionStatusWebhook) {
          yield* input.creditLedger.applySubscriptionStatusWebhook({
            eventId: eventId ? `${eventId}:status` : `cs_status:${readStr(dataObj, "id")}`,
            eventType: "checkout.session.completed",
            accountId: billingAccountId,
            ...(rawTeamId ? { teamId: rawTeamId } : {}),
            planId: inferredRecurringTier,
            ...(stripeCustomerId ? { stripeCustomerId } : {}),
            ...(subId ? { stripeSubscriptionId: subId } : {}),
            ...(keepGoingOpt !== undefined ? { keepGoingOnCredits: keepGoingOpt } : {}),
            nowMs: now
          })
        }

        // If checkout completed with immediate payment and an invoice/session anchor, grant cycle 1 idempotently.
        if (
          paymentStatus === "paid" &&
          invoiceId.length > 0 &&
          input.creditLedger.applySubscriptionRenewalWebhook
        ) {
          const renewal = yield* input.creditLedger.applySubscriptionRenewalWebhook({
            eventId: eventId || `evt_cs_${readStr(dataObj, "id")}`,
            invoiceId,
            accountId: billingAccountId,
            ...(rawTeamId ? { teamId: rawTeamId } : {}),
            ...(rawActorId ? { actorAccountId: rawActorId } : {}),
            planId: inferredRecurringTier,
            ...(stripeCustomerId ? { stripeCustomerId } : {}),
            ...(subId ? { stripeSubscriptionId: subId } : {}),
            ...(keepGoingOpt !== undefined ? { keepGoingOnCredits: keepGoingOpt } : {}),
            nowMs: now
          })
          return {
            status: 200,
            body: {
              ok: renewal.ok,
              eventType,
              planId: renewal.planId,
              alreadyGranted: renewal.idempotentReplay,
              rolledOverMicros: renewal.rolledOverMicros,
              grantedMonthlyMicros: renewal.grantedMonthlyMicros,
              balanceUsdMicros: renewal.status.balanceUsdMicros
            }
          }
        }

        const summary = yield* input.creditLedger.getAccountSummary(billingAccountId, now)
        return {
          status: 200,
          body: {
            ok: true,
            eventType,
            planId: inferredRecurringTier,
            subscriptionActivated: true,
            balanceUsdMicros: summary.balanceUsdMicros
          }
        }
      }

      // One-time PAYG Stripe top-up (`stripe_topup` — never expires)
      const sessionId = readStr(dataObj, "id")
      const paymentStatus = readStr(dataObj, "payment_status")
      const amountMicrosRaw = Number(meta["usdMicros"] ?? 0)
      const amountTotalCents = Number(dataObj["amount_total"] ?? 0)
      const derivedMicros =
        Number.isFinite(amountTotalCents) && amountTotalCents > 0
          ? Math.trunc(amountTotalCents) * 10_000
          : Math.trunc(amountMicrosRaw)

      if (paymentStatus !== "paid" || grantType !== "stripe_topup") {
        return {
          status: 200,
          body: { ok: true, ignored: true, paymentStatus, grantType }
        }
      }
      if (!sessionId || !billingAccountId || !Number.isFinite(derivedMicros) || derivedMicros <= 0) {
        return {
          status: 400,
          body: { error: "Missing required Stripe top-up metadata.", code: "invalid_metadata" }
        }
      }
      if (!input.creditLedger.grantCredits) {
        return {
          status: 503,
          body: { error: "Credit ledger grant handler unavailable.", code: "ledger_unavailable" }
        }
      }
      const result = yield* input.creditLedger.grantCredits({
        accountId: billingAccountId,
        ...(rawTeamId ? { teamId: rawTeamId } : {}),
        ...(rawActorId ? { actorAccountId: rawActorId } : {}),
        grantId: `stripe_cs_${sessionId}`,
        amountMicros: derivedMicros,
        expiresAtMs: PAYG_NEVER_EXPIRES_AT_MS,
        grantType: "stripe_topup",
        bucket: "payg",
        reason: rawTeamId
          ? `Stripe Team USD credit top-up (${sessionId})`
          : `Stripe USD credit top-up (${sessionId})`,
        nowMs: now
      })
      if (!result.ok) {
        return {
          status: 500,
          body: {
            error: result.message ?? "Credit grant failed.",
            code: result.code ?? "grant_failed"
          }
        }
      }
      if (stripeCustomerId && input.creditLedger.updateAccountProfile) {
        const targetId = rawActorId || rawAccountId
        if (targetId && !targetId.startsWith("team:")) {
          yield* input.creditLedger
            .updateAccountProfile({
              accountId: targetId,
              stripeCustomerId,
              updatedMs: now
            })
            .pipe(Effect.ignore)
        }
      }
      return {
        status: 200,
        body: {
          ok: true,
          grantId: result.grantId,
          alreadyGranted: result.alreadyGranted,
          amountMicros: result.amountMicros,
          balanceUsdMicros: result.status.balanceUsdMicros
        }
      }
    }

    // 2. invoice.paid (monthly renewal with capped rollover + 25% L0 treasury allocation)
    if (eventType === "invoice.paid") {
      const invoiceId = readStr(dataObj, "id")
      const subId = readStr(dataObj, "subscription")
      if (!invoiceId || !billingAccountId || !inferredRecurringTier) {
        return {
          status: 400,
          body: {
            error: "Missing invoiceId, accountId, or subscription plan tier on invoice.paid.",
            code: "invalid_invoice_metadata"
          }
        }
      }
      if (!input.creditLedger.applySubscriptionRenewalWebhook) {
        return {
          status: 503,
          body: {
            error: "Subscription renewal handler unavailable.",
            code: "ledger_unavailable"
          }
        }
      }
      const linesObj =
        typeof dataObj["lines"] === "object" && dataObj["lines"] !== null
          ? (dataObj["lines"] as Record<string, unknown>)
          : null
      const firstLine =
        linesObj && Array.isArray(linesObj["data"]) && typeof linesObj["data"][0] === "object" && linesObj["data"][0] !== null
          ? (linesObj["data"][0] as Record<string, unknown>)
          : null
      const linePeriod =
        firstLine && typeof firstLine["period"] === "object" && firstLine["period"] !== null
          ? (firstLine["period"] as Record<string, unknown>)
          : null
      const periodStartSec = Number(linePeriod?.["start"] ?? dataObj["period_start"] ?? 0)
      const periodEndSec = Number(linePeriod?.["end"] ?? dataObj["period_end"] ?? 0)
      const upstreamCogsRaw = Number(meta["upstreamCogsMicros"] ?? 0)
      const renewal = yield* input.creditLedger.applySubscriptionRenewalWebhook({
        eventId: eventId || `evt_inv_${invoiceId}`,
        invoiceId,
        accountId: billingAccountId,
        ...(rawTeamId ? { teamId: rawTeamId } : {}),
        ...(rawActorId ? { actorAccountId: rawActorId } : {}),
        planId: inferredRecurringTier,
        ...(stripeCustomerId ? { stripeCustomerId } : {}),
        ...(subId ? { stripeSubscriptionId: subId } : {}),
        ...(keepGoingOpt !== undefined ? { keepGoingOnCredits: keepGoingOpt } : {}),
        ...(periodStartSec > 0 ? { currentPeriodStartMs: Math.trunc(periodStartSec * 1000) } : {}),
        ...(periodEndSec > 0 ? { currentPeriodEndMs: Math.trunc(periodEndSec * 1000) } : {}),
        ...(Number.isFinite(upstreamCogsRaw) && upstreamCogsRaw >= 0
          ? { upstreamCogsMicros: Math.trunc(upstreamCogsRaw) }
          : {}),
        nowMs: now
      })
      if (!renewal.ok) {
        return {
          status: 400,
          body: {
            error: renewal.message ?? "Subscription renewal failed.",
            code: renewal.code ?? "renewal_failed"
          }
        }
      }
      return {
        status: 200,
        body: {
          ok: true,
          eventType,
          invoiceId,
          planId: renewal.planId,
          idempotentReplay: renewal.idempotentReplay,
          rolledOverMicros: renewal.rolledOverMicros,
          grantedMonthlyMicros: renewal.grantedMonthlyMicros,
          newSubscriptionBucketMicros: renewal.newSubscriptionBucketMicros,
          pausedReason: renewal.pausedReason,
          balanceUsdMicros: renewal.status.balanceUsdMicros,
          spendableUsdMicros: renewal.status.spendableUsdMicros
        }
      }
    }

    // 3. invoice.payment_failed -> stamp pausedReason: "payment_required"
    if (eventType === "invoice.payment_failed") {
      if (!billingAccountId) {
        return {
          status: 400,
          body: { error: "Missing accountId on invoice.payment_failed.", code: "invalid_metadata" }
        }
      }
      if (!input.creditLedger.applySubscriptionStatusWebhook) {
        return {
          status: 503,
          body: { error: "Subscription status handler unavailable.", code: "ledger_unavailable" }
        }
      }
      const subId = readStr(dataObj, "subscription")
      const res = yield* input.creditLedger.applySubscriptionStatusWebhook({
        eventId: eventId || `evt_fail_${readStr(dataObj, "id")}`,
        eventType: "invoice.payment_failed",
        accountId: billingAccountId,
        ...(rawTeamId ? { teamId: rawTeamId } : {}),
        ...(inferredRecurringTier ? { planId: inferredRecurringTier } : {}),
        ...(stripeCustomerId ? { stripeCustomerId } : {}),
        ...(subId ? { stripeSubscriptionId: subId } : {}),
        pausedReason: "payment_required",
        ...(keepGoingOpt !== undefined ? { keepGoingOnCredits: keepGoingOpt } : {}),
        nowMs: now
      })
      return {
        status: 200,
        body: {
          ok: res.ok,
          eventType,
          idempotentReplay: res.idempotentReplay,
          pausedReason: res.pausedReason,
          balanceUsdMicros: res.status.balanceUsdMicros,
          spendableUsdMicros: res.status.spendableUsdMicros
        }
      }
    }

    // 4. customer.subscription.updated & 5. customer.subscription.deleted
    if (
      eventType === "customer.subscription.updated" ||
      eventType === "customer.subscription.deleted"
    ) {
      if (!billingAccountId) {
        return {
          status: 400,
          body: { error: `Missing accountId on ${eventType}.`, code: "invalid_metadata" }
        }
      }
      if (!input.creditLedger.applySubscriptionStatusWebhook) {
        return {
          status: 503,
          body: { error: "Subscription status handler unavailable.", code: "ledger_unavailable" }
        }
      }
      const subId = readStr(dataObj, "id")
      const stripeSubStatus = readStr(dataObj, "status").toLowerCase()
      const cancelAtPeriodEnd = dataObj["cancel_at_period_end"] === true
      const periodStartSec = Number(dataObj["current_period_start"] ?? 0)
      const periodEndSec = Number(dataObj["current_period_end"] ?? 0)
      const mappedPausedReason: SubscriptionPausedReason | null | undefined =
        eventType === "customer.subscription.deleted"
          ? null
          : stripeSubStatus === "past_due" || stripeSubStatus === "unpaid"
            ? "payment_required"
            : stripeSubStatus === "active" || stripeSubStatus === "trialing"
              ? null
              : undefined

      const planId: SubscriptionPlanId | undefined =
        inferredRecurringTier ??
        (rawPlanMeta ? normalizeSubscriptionPlanId(rawPlanMeta) : undefined)

      const res = yield* input.creditLedger.applySubscriptionStatusWebhook({
        eventId: eventId || `evt_sub_${subId}_${eventType}`,
        eventType,
        accountId: billingAccountId,
        ...(rawTeamId ? { teamId: rawTeamId } : {}),
        ...(planId ? { planId } : {}),
        ...(stripeCustomerId ? { stripeCustomerId } : {}),
        ...(subId ? { stripeSubscriptionId: subId } : {}),
        ...(mappedPausedReason !== undefined ? { pausedReason: mappedPausedReason } : {}),
        ...(keepGoingOpt !== undefined ? { keepGoingOnCredits: keepGoingOpt } : {}),
        cancelAtPeriodEnd,
        ...(periodStartSec > 0 ? { currentPeriodStartMs: Math.trunc(periodStartSec * 1000) } : {}),
        ...(periodEndSec > 0 ? { currentPeriodEndMs: Math.trunc(periodEndSec * 1000) } : {}),
        nowMs: now
      })
      return {
        status: 200,
        body: {
          ok: res.ok,
          eventType,
          planId: res.planId,
          idempotentReplay: res.idempotentReplay,
          pausedReason: res.pausedReason,
          balanceUsdMicros: res.status.balanceUsdMicros,
          spendableUsdMicros: res.status.spendableUsdMicros
        }
      }
    }

    return {
      status: 200,
      body: { ok: true, ignored: true, eventType }
    }
  })

const SubscriptionCheckoutBodySchema = Schema.Struct({
  planId: RecurringSubscriptionTierSchema,
  teamId: Schema.optional(Schema.String),
  keepGoingOnCredits: Schema.optional(Schema.Boolean),
  successUrl: Schema.optional(Schema.String),
  cancelUrl: Schema.optional(Schema.String)
})

const PatchSubscriptionBodySchema = Schema.Struct({
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  planId: Schema.optional(SubscriptionPlanIdSchema),
  keepGoingOnCredits: Schema.optional(Schema.Boolean),
  autoTopUpEnabled: Schema.optional(Schema.Boolean),
  autoTopUpThresholdUsd: Schema.optional(Schema.Number),
  autoTopUpAmountUsd: Schema.optional(Schema.Number),
  memberSpendCapUsd: Schema.optional(Schema.NullOr(Schema.Number)),
  memberSpendCapUsdMicros: Schema.optional(Schema.NullOr(Schema.Number))
})

const resolveSafeOriginRedirect = (
  candidate: string | undefined,
  fallbackOrigin: string,
  defaultPath: string
): string => {
  const origin = fallbackOrigin.replace(/\/+$/, "")
  if (!candidate || candidate.trim().length === 0) return `${origin}${defaultPath}`
  try {
    const parsed = new URL(candidate.trim())
    const allowed = new URL(origin)
    if (parsed.origin === allowed.origin) return parsed.toString()
  } catch {
    return `${origin}${defaultPath}`
  }
  return `${origin}${defaultPath}`
}

export const buildSubscriptionRouteHandlers = (deps: {
  readonly authenticate: (
    req: HttpServerRequest.HttpServerRequest
  ) => Effect.Effect<{ readonly accountId: string; readonly email?: string | undefined; readonly label: string }, AuthError>
  readonly creditLedger: CreditLedgerServiceApi
  readonly teamProjectStore: TeamProjectStoreApi | null
  readonly verifySignature: (input: {
    readonly rawBody: string
    readonly signatureHeader: string
    readonly webhookSecret: string
  }) => { readonly ok: boolean; readonly reason?: string | undefined }
}) => [
  declareRoute(ROUTE_CREATE_SUBSCRIPTION_CHECKOUT, (req) =>
    Effect.gen(function* () {
      const principal = yield* deps.authenticate(req)
      const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
      const parsed = Schema.decodeUnknownOption(SubscriptionCheckoutBodySchema)(raw)
      if (parsed._tag === "None") {
        return yield* jsonResponse(
          { error: "Invalid subscription checkout payload (expected plus, super, or ultra).", code: "invalid_input" },
          400
        )
      }
      const stripeSecretKey = (yield* readOptCfg("STRIPE_SECRET_KEY")).trim()
      if (stripeSecretKey.length === 0) {
        return yield* jsonResponse(
          { error: "Stripe subscription checkout is not configured on this server.", code: "stripe_not_configured" },
          503
        )
      }
      const requestedTeamId = (parsed.value.teamId ?? "").trim()
      if (requestedTeamId.length > 0 && deps.teamProjectStore !== null) {
        const details = yield* deps.teamProjectStore
          .getTeam(principal.accountId, requestedTeamId)
          .pipe(Effect.orElseSucceed(() => null))
        if (details === null) {
          return yield* jsonResponse(
            { error: `You do not have access to team ${requestedTeamId}.`, code: "forbidden" },
            403
          )
        }
      }
      const publicOrigin = (yield* readOptCfg("OA_PUBLIC_ORIGIN", "https://openagents.com")).trim()
      const successUrl = resolveSafeOriginRedirect(
        parsed.value.successUrl,
        publicOrigin,
        "/settings/billing?subscription=success"
      )
      const cancelUrl = resolveSafeOriginRedirect(
        parsed.value.cancelUrl,
        publicOrigin,
        "/settings/billing?subscription=cancelled"
      )
      const profile = deps.creditLedger.getAccountProfile
        ? yield* deps.creditLedger.getAccountProfile(principal.accountId)
        : null
      const catalog = yield* readStripeSubscriptionCatalogEffect
      const form = buildStripeSubscriptionCheckoutFormBody({
        accountId: principal.accountId,
        ...(requestedTeamId
          ? { teamId: requestedTeamId, actorAccountId: principal.accountId }
          : {}),
        email: profile?.billingEmail ?? principal.email,
        ...(profile?.stripeCustomerId ? { stripeCustomerId: profile.stripeCustomerId } : {}),
        planId: parsed.value.planId,
        keepGoingOnCredits: parsed.value.keepGoingOnCredits,
        successUrl,
        cancelUrl,
        catalog
      })
      const stripeResp = yield* effectFetchText("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${stripeSecretKey}`,
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": `oa_sub_${principal.accountId}_${parsed.value.planId}_${Math.floor(Date.now() / 15_000)}`
        },
        body: form.toString()
      }).pipe(Effect.orElseSucceed(() => null))
      if (!stripeResp || !stripeResp.ok) {
        return yield* jsonResponse(
          { error: "Stripe subscription session creation failed.", code: "stripe_upstream_error" },
          502
        )
      }
      const SessionSchema = Schema.fromJsonString(
        Schema.Struct({ id: Schema.optional(Schema.String), url: Schema.optional(Schema.String) })
      )
      const sessionPayload = yield* Schema.decodeUnknownEffect(SessionSchema)(
        stripeResp.text
      ).pipe(Effect.orElseSucceed(() => null))
      if (!sessionPayload?.id || !sessionPayload.url) {
        return yield* jsonResponse(
          { error: "Stripe response missing checkout session id or url.", code: "stripe_upstream_error" },
          502
        )
      }
      const spec = resolveSubscriptionPlanSpec(parsed.value.planId)
      return yield* jsonResponse({
        ok: true,
        sessionId: sessionPayload.id,
        url: sessionPayload.url,
        planId: parsed.value.planId,
        monthlyPriceMicros: spec.monthlyPriceMicros,
        monthlyCreditsMicros: spec.monthlyCreditsMicros,
        rolloverCapMicros: spec.rolloverCapMicros,
        perSeatFeeMicros: 0
      })
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof AuthError) {
          return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
        }
        return jsonResponse({ error: "Subscription checkout failed.", code: "internal_error" }, 500)
      })
    )
  ),

  declareRoute(ROUTE_PATCH_SUBSCRIPTION_SETTINGS, (req) =>
    Effect.gen(function* () {
      const principal = yield* deps.authenticate(req)
      const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
      const parsed = Schema.decodeUnknownOption(PatchSubscriptionBodySchema)(raw)
      if (parsed._tag === "None") {
        return yield* jsonResponse(
          { error: "Invalid subscription settings payload.", code: "invalid_input" },
          400
        )
      }
      const body = parsed.value
      const cleanTeam = (body.teamId ?? "").trim()
      if (cleanTeam.length > 0 && deps.teamProjectStore !== null) {
        const details = yield* deps.teamProjectStore
          .getTeam(principal.accountId, cleanTeam)
          .pipe(Effect.orElseSucceed(() => null))
        if (details === null) {
          return yield* jsonResponse(
            { error: `You do not have access to team ${cleanTeam}.`, code: "forbidden" },
            403
          )
        }
      }
      const resolvedMemberCapMicros =
        body.memberSpendCapUsdMicros !== undefined
          ? body.memberSpendCapUsdMicros === null || body.memberSpendCapUsdMicros <= 0
            ? null
            : Math.trunc(body.memberSpendCapUsdMicros)
          : body.memberSpendCapUsd !== undefined
            ? body.memberSpendCapUsd === null || body.memberSpendCapUsd <= 0
              ? null
              : Math.round(body.memberSpendCapUsd * USD_MICROS_PER_DOLLAR)
            : undefined

      if (!deps.creditLedger.updateSubscriptionSettings) {
        return yield* jsonResponse(
          { error: "Subscription settings unavailable.", code: "ledger_unavailable" },
          503
        )
      }
      if (body.planId !== undefined && (isRecurringSubscriptionTier(body.planId) || body.planId === "enterprise")) {
        const billingId = cleanTeam ? teamCreditAccountId(cleanTeam) : principal.accountId
        const existingSub = deps.creditLedger.getSubscriptionState
          ? yield* deps.creditLedger.getSubscriptionState(billingId)
          : null
        const alreadyActiveSamePlan =
          existingSub !== null && existingSub.status === "active" && existingSub.planId === body.planId
        if (!alreadyActiveSamePlan) {
          return yield* jsonResponse(
            {
              error: "Paid subscription plans require Stripe Checkout or Enterprise provisioning.",
              code: "paid_plan_requires_checkout"
            },
            402
          )
        }
      }
      const updated = yield* deps.creditLedger.updateSubscriptionSettings({
        accountId: principal.accountId,
        ...(cleanTeam ? { teamId: cleanTeam } : {}),
        ...(body.planId !== undefined ? { planId: body.planId } : {}),
        ...(body.keepGoingOnCredits !== undefined
          ? { keepGoingOnCredits: body.keepGoingOnCredits }
          : {}),
        ...(body.autoTopUpEnabled !== undefined
          ? { autoTopUpEnabled: body.autoTopUpEnabled }
          : {}),
        ...(body.autoTopUpThresholdUsd !== undefined && Number.isFinite(body.autoTopUpThresholdUsd)
          ? { autoTopUpThresholdMicros: Math.round(body.autoTopUpThresholdUsd * USD_MICROS_PER_DOLLAR) }
          : {}),
        ...(body.autoTopUpAmountUsd !== undefined && Number.isFinite(body.autoTopUpAmountUsd)
          ? { autoTopUpAmountMicros: Math.round(body.autoTopUpAmountUsd * USD_MICROS_PER_DOLLAR) }
          : {}),
        ...(resolvedMemberCapMicros !== undefined
          ? { memberSpendCapUsdMicros: resolvedMemberCapMicros }
          : {})
      })
      return yield* jsonResponse({
        ok: true,
        subscription: updated,
        memberSpendCapUsdMicros: resolvedMemberCapMicros ?? null
      })
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof AuthError) {
          return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
        }
        return jsonResponse({ error: "Failed to update subscription settings.", code: "internal_error" }, 500)
      })
    )
  ),

  declareRoute(ROUTE_STRIPE_SUBSCRIPTION_WEBHOOK, (req) =>
    Effect.gen(function* () {
      const webhookSecret = (yield* readOptCfg("STRIPE_WEBHOOK_SECRET")).trim()
      if (webhookSecret.length === 0) {
        return yield* jsonResponse(
          { error: "Stripe webhook secret is not configured.", code: "stripe_not_configured" },
          503
        )
      }
      const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
      const sigHeader = String(req.headers["stripe-signature"] ?? "")
      const verified = deps.verifySignature({
        rawBody,
        signatureHeader: sigHeader,
        webhookSecret
      })
      if (!verified.ok) {
        return yield* jsonResponse(
          { error: "Invalid Stripe webhook signature.", code: verified.reason ?? "invalid_signature" },
          400
        )
      }
      const WebhookEventSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
      const event = yield* Schema.decodeUnknownEffect(WebhookEventSchema)(rawBody).pipe(
        Effect.orElseSucceed(() => null)
      )
      if (event === null) {
        return yield* jsonResponse({ error: "Malformed JSON body.", code: "invalid_json" }, 400)
      }
      const catalog = yield* readStripeSubscriptionCatalogEffect
      const processed = yield* processVerifiedStripeWebhookEvent({
        event,
        creditLedger: deps.creditLedger,
        catalog
      })
      return yield* jsonResponse(processed.body, processed.status)
    })
  )
]

export const StripeSubscriptionWebhookRoutes = (
  verifySignature: (input: {
    readonly rawBody: string
    readonly signatureHeader: string
    readonly webhookSecret: string
  }) => { readonly ok: boolean; readonly reason?: string | undefined }
) =>
  HttpRouter.addAll(
    Effect.gen(function* () {
      const auth = yield* Auth
      const creditLedger = yield* CreditLedgerService
      const teamOpt = yield* Effect.serviceOption(TeamProjectStore)
      const teamProjectStore = teamOpt._tag === "Some" ? teamOpt.value : null
      return buildSubscriptionRouteHandlers({
        authenticate: (req) => auth.resolveHeaders(req.headers, req.method),
        creditLedger,
        teamProjectStore,
        verifySignature
      })
    })
  )
