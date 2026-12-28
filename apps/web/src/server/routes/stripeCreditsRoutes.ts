// Firm reason: 1 (Two-Track mode endpoint and self-serve Stripe USD-credit checkout + signed webhook #14459 Wave T1).
import crypto from "node:crypto"
import { Config, ConfigProvider, Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  evaluateProEntitlement,
  OA_SCHEMA_MODE_STATE,
  USD_CREDIT_TOPUP_PRESETS_USD,
  USD_MICROS_PER_DOLLAR
} from "@openagentsinc/shared/mode.ts"
import {
  formatBillingHistoryCsv,
  formatBillingModelLabel,
  formatPlanLabel,
  grantTypeToBillingLabel,
  RedeemCodeRequestSchema,
  resolveRateLimitsForPlan,
  UpdateBillingProfileRequestSchema,
  type BillingHistoryRow,
  type BillingProfileResponse,
  type CreditGrantHistoryItem,
  type PaymentMethodSummary
} from "@openagentsinc/shared/billing.ts"
import {
  evaluateStarterGrant,
  isRecurringSubscriptionTier,
  PAYG_NEVER_EXPIRES_AT_MS,
  resolveBillingAccountId,
  teamCreditAccountId
} from "@openagentsinc/shared/credits.ts"
import { Auth, AuthError } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { GatewayV1Service } from "../GatewayV1Service.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { effectFetchText } from "../http/effectHttp.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"
import {
  buildStripeSubscriptionCheckoutFormBody,
  buildSubscriptionRouteHandlers,
  processVerifiedStripeWebhookEvent,
  readStripeSubscriptionCatalogEffect,
  resolveStripeSubscriptionCatalogFromEnv,
  STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_SPECS,
  StripeSubscriptionWebhookRoutes,
  type StripeSubscriptionCatalogIds
} from "./stripeSubscriptionWebhooks.ts"

export {
  buildStripeSubscriptionCheckoutFormBody,
  processVerifiedStripeWebhookEvent,
  resolveStripeSubscriptionCatalogFromEnv,
  STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_SPECS,
  StripeSubscriptionWebhookRoutes,
  type StripeSubscriptionCatalogIds
}

const readOptCfg = (name: string, fallback = "") =>
  Effect.suspend(() =>
    Config.withDefault(Config.String(name), fallback).parse(ConfigProvider.fromEnv())
  ).pipe(Effect.orElseSucceed(() => fallback))

const readStripeCatalogEffect = Effect.gen(function*() {
  const productId = (yield* readOptCfg("OA_STRIPE_PRODUCT_USD_CREDITS_ID")).trim()
  const p10 = (yield* readOptCfg("OA_STRIPE_PRICE_TOPUP_10_ID")).trim()
  const p25 = (yield* readOptCfg("OA_STRIPE_PRICE_TOPUP_25_ID")).trim()
  const p50 = (yield* readOptCfg("OA_STRIPE_PRICE_TOPUP_50_ID")).trim()
  const p100 = (yield* readOptCfg("OA_STRIPE_PRICE_TOPUP_100_ID")).trim()
  return resolveStripeCatalogFromEnv({
    OA_STRIPE_PRODUCT_USD_CREDITS_ID: productId,
    OA_STRIPE_PRICE_TOPUP_10_ID: p10,
    OA_STRIPE_PRICE_TOPUP_25_ID: p25,
    OA_STRIPE_PRICE_TOPUP_50_ID: p50,
    OA_STRIPE_PRICE_TOPUP_100_ID: p100
  })
})
const STRIPE_WEBHOOK_MAX_SKEW_SEC = 300

const ROUTE_GET_MODE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/mode",
  authScope: "authenticated",
  summary: "Return canonical Two-Track Local vs. Pro runtime mode state, plan, USD balance, and Stripe top-up readiness"
}

const ROUTE_CREATE_CHECKOUT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/credits/checkout",
  authScope: "authenticated",
  summary: "Create a real Stripe Checkout session to top up Pro USD credits (fail-closed when Stripe is not configured)"
}

const ROUTE_STRIPE_WEBHOOK: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/webhooks/stripe-credits",
  authScope: "public",
  summary: "Verify HMAC-SHA256 Stripe-Signature webhook and idempotently grant purchased USD credits to creditLedger"
}

const ROUTE_GET_BILLING_PROFILE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/billing/profile",
  authScope: "authenticated",
  summary: "Fetch consolidated USD credit balance, plan, auto-recharge, billing email/address, payment method, rate limits, and history"
}

const ROUTE_PATCH_BILLING_PROFILE: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/billing/profile",
  authScope: "authenticated",
  summary: "Update account or workspace billing email, billing address, spend cap, display name, and privacy defaults"
}

const ROUTE_BILLING_PORTAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/billing/portal",
  authScope: "authenticated",
  summary: "Create a Stripe Customer Billing Portal session to manage payment methods and invoices"
}

const ROUTE_BILLING_HISTORY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/billing/history",
  authScope: "authenticated",
  summary: "List billing history (credit grants and usage debits) as JSON or CSV export"
}

const ROUTE_REDEEM_CREDITS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/credits/redeem",
  authScope: "authenticated",
  summary: "Validate and idempotently redeem a promotional USD credit code"
}

export const STRIPE_CREDITS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_MODE,
  ROUTE_CREATE_CHECKOUT,
  ROUTE_STRIPE_WEBHOOK,
  ROUTE_GET_BILLING_PROFILE,
  ROUTE_PATCH_BILLING_PROFILE,
  ROUTE_BILLING_PORTAL,
  ROUTE_BILLING_HISTORY,
  ROUTE_REDEEM_CREDITS,
  ...STRIPE_SUBSCRIPTION_WEBHOOK_ROUTE_SPECS
]

const CheckoutBodySchema = Schema.Struct({
  amountUsd: Schema.Number,
  teamId: Schema.optional(Schema.String),
  successUrl: Schema.optional(Schema.String),
  cancelUrl: Schema.optional(Schema.String)
})

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

/**
 * Verifies Stripe's `Stripe-Signature` header (`t=<unix>,v1=<hex>`) using constant-time
 * HMAC-SHA256 comparison and a 5-minute replay window.
 */
export function verifyStripeWebhookSignature(input: {
  readonly rawBody: string
  readonly signatureHeader: string
  readonly webhookSecret: string
  readonly nowSec?: number | undefined
}): { readonly ok: boolean; readonly reason?: string | undefined } {
  const secret = input.webhookSecret.trim()
  if (secret.length === 0) {
    return { ok: false, reason: "webhook_secret_missing" }
  }
  const header = input.signatureHeader.trim()
  if (header.length === 0) {
    return { ok: false, reason: "signature_missing" }
  }
  let timestampSec = -1
  const v1Sigs: Array<string> = []
  for (const part of header.split(",")) {
    const eq = part.indexOf("=")
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    if (key === "t") {
      const parsed = Number(val)
      if (Number.isFinite(parsed) && parsed > 0) {
        timestampSec = Math.trunc(parsed)
      }
    } else if (key === "v1" && /^[0-9a-f]{64}$/i.test(val)) {
      v1Sigs.push(val.toLowerCase())
    }
  }
  if (timestampSec <= 0 || v1Sigs.length === 0) {
    return { ok: false, reason: "signature_malformed" }
  }
  const nowSec = Math.trunc(input.nowSec ?? Date.now() / 1000)
  if (Math.abs(nowSec - timestampSec) > STRIPE_WEBHOOK_MAX_SKEW_SEC) {
    return { ok: false, reason: "signature_expired" }
  }
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestampSec}.${input.rawBody}`, "utf8")
    .digest()
  for (const candidateHex of v1Sigs) {
    const candidate = Buffer.from(candidateHex, "hex")
    if (candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected)) {
      return { ok: true }
    }
  }
  return { ok: false, reason: "signature_mismatch" }
}

export interface StripeCheckoutCatalogIds {
  readonly productId?: string | undefined
  readonly presetPriceIds?: Partial<Record<number, string>> | undefined
}

export function resolveStripeCatalogFromEnv(
  env: Readonly<Record<string, string | undefined>>
): StripeCheckoutCatalogIds {
  const productId = (env["OA_STRIPE_PRODUCT_USD_CREDITS_ID"] ?? "").trim() || undefined
  const p10 = (env["OA_STRIPE_PRICE_TOPUP_10_ID"] ?? "").trim()
  const p25 = (env["OA_STRIPE_PRICE_TOPUP_25_ID"] ?? "").trim()
  const p50 = (env["OA_STRIPE_PRICE_TOPUP_50_ID"] ?? "").trim()
  const p100 = (env["OA_STRIPE_PRICE_TOPUP_100_ID"] ?? "").trim()
  const presetPriceIds: Partial<Record<number, string>> = {
    ...(p10.length > 0 ? { 10: p10 } : {}),
    ...(p25.length > 0 ? { 25: p25 } : {}),
    ...(p50.length > 0 ? { 50: p50 } : {}),
    ...(p100.length > 0 ? { 100: p100 } : {})
  }
  return {
    ...(productId ? { productId } : {}),
    ...(Object.keys(presetPriceIds).length > 0 ? { presetPriceIds } : {})
  }
}

export function buildStripeCheckoutFormBody(input: {
  readonly accountId: string
  readonly teamId?: string | undefined
  readonly actorAccountId?: string | undefined
  readonly email?: string | undefined
  readonly stripeCustomerId?: string | undefined
  readonly amountUsd: number
  readonly successUrl: string
  readonly cancelUrl: string
  readonly catalog?: StripeCheckoutCatalogIds | undefined
}): URLSearchParams {
  const cleanUsd = Math.trunc(input.amountUsd)
  const amountCents = cleanUsd * 100
  const amountMicros = cleanUsd * USD_MICROS_PER_DOLLAR
  const cleanTeamId = (input.teamId ?? "").trim()
  const billingAccountId = resolveBillingAccountId(input.accountId, cleanTeamId || undefined)
  const params = new URLSearchParams()
  params.set("mode", "payment")
  params.set("success_url", input.successUrl)
  params.set("cancel_url", input.cancelUrl)
  params.set("client_reference_id", billingAccountId)
  if (input.stripeCustomerId && input.stripeCustomerId.trim().length > 0) {
    params.set("customer", input.stripeCustomerId.trim())
  } else {
    params.set("customer_creation", "always")
    if (input.email && input.email.trim().length > 0) {
      params.set("customer_email", input.email.trim())
    }
  }
  const presetPriceId = input.catalog?.presetPriceIds?.[cleanUsd]?.trim()
  const catalogProductId = input.catalog?.productId?.trim()
  if (presetPriceId && presetPriceId.length > 0) {
    // Use Alchemy-provisioned catalog Price ID so restricted rk_live_* keys with
    // read-only prices_read / products_read never require inline product/price writes.
    params.set("line_items[0][price]", presetPriceId)
    params.set("line_items[0][quantity]", "1")
  } else if (catalogProductId && catalogProductId.length > 0) {
    params.set("line_items[0][price_data][currency]", "usd")
    params.set("line_items[0][price_data][unit_amount]", String(amountCents))
    params.set("line_items[0][price_data][product]", catalogProductId)
    params.set("line_items[0][quantity]", "1")
  } else {
    params.set("line_items[0][price_data][currency]", "usd")
    params.set("line_items[0][price_data][unit_amount]", String(amountCents))
    params.set(
      "line_items[0][price_data][product_data][name]",
      cleanTeamId.length > 0
        ? `OpenAgents Team Credits ($${cleanUsd}.00 USD)`
        : `OpenAgents Pro Credits ($${cleanUsd}.00 USD)`
    )
    params.set("line_items[0][quantity]", "1")
  }
  params.set("metadata[accountId]", billingAccountId)
  if (cleanTeamId.length > 0) {
    params.set("metadata[teamId]", cleanTeamId)
    if (input.actorAccountId && input.actorAccountId.trim().length > 0) {
      params.set("metadata[actorAccountId]", input.actorAccountId.trim())
    }
  }
  params.set("metadata[usdMicros]", String(amountMicros))
  params.set("metadata[amountUsd]", String(cleanUsd))
  params.set("metadata[grantType]", "stripe_topup")
  return params
}

function resolveSafeRedirectUrl(
  candidate: string | undefined,
  fallbackOrigin: string,
  defaultPath: string
): string {
  const origin = fallbackOrigin.replace(/\/+$/, "")
  if (!candidate || candidate.trim().length === 0) {
    return `${origin}${defaultPath}`
  }
  try {
    const parsed = new URL(candidate.trim())
    const allowedOrigin = new URL(origin)
    if (parsed.origin === allowedOrigin.origin) {
      return parsed.toString()
    }
  } catch {
    // Fall back to canonical origin URL
  }
  return `${origin}${defaultPath}`
}

const PromoCodeEntrySchema = Schema.Struct({
  code: Schema.String,
  amountUsd: Schema.Number,
  expiryDays: Schema.optional(Schema.Number),
  label: Schema.optional(Schema.String)
})

const PromoCodeCatalogSchema = Schema.fromJsonString(Schema.Array(PromoCodeEntrySchema))

const parsePromoCodesFromEnv = (raw: string): ReadonlyArray<typeof PromoCodeEntrySchema.Type> => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return []
  const decoded = Schema.decodeUnknownOption(PromoCodeCatalogSchema)(trimmed)
  return decoded._tag === "Some" ? decoded.value : []
}

const fetchStripeCustomerDefaultCard = (
  stripeSecretKey: string,
  customerId: string
): Effect.Effect<PaymentMethodSummary | null> =>
  Effect.gen(function*() {
    const cleanKey = stripeSecretKey.trim()
    const cleanCust = customerId.trim()
    if (cleanKey.length === 0 || cleanCust.length === 0) return null
    const resp = yield* effectFetchText(
      `https://api.stripe.com/v1/customers/${encodeURIComponent(cleanCust)}/payment_methods?type=card&limit=1`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${cleanKey}` }
      }
    ).pipe(Effect.orElseSucceed(() => null))
    if (!resp || !resp.ok) return null
    const CardListSchema = Schema.fromJsonString(
      Schema.Struct({
        data: Schema.optional(
          Schema.Array(
            Schema.Struct({
              card: Schema.optional(
                Schema.Struct({
                  brand: Schema.optional(Schema.String),
                  last4: Schema.optional(Schema.String),
                  exp_month: Schema.optional(Schema.Number),
                  exp_year: Schema.optional(Schema.Number)
                })
              )
            })
          )
        )
      })
    )
    const parsed = yield* Schema.decodeUnknownEffect(CardListSchema)(resp.text).pipe(
      Effect.orElseSucceed(() => null)
    )
    const card = parsed?.data?.[0]?.card
    if (!card?.last4 || !card.exp_month || !card.exp_year) return null
    const rawBrand = (card.brand ?? "Card").trim()
    const brand = rawBrand.length > 0 ? rawBrand[0]!.toUpperCase() + rawBrand.slice(1) : "Card"
    return {
      brand,
      last4: card.last4,
      expMonth: card.exp_month,
      expYear: card.exp_year
    }
  })

const buildBillingHistoryRows = (input: {
  readonly grants: ReadonlyArray<CreditGrantHistoryItem>
  readonly ledgerEntries: ReadonlyArray<{
    readonly entryId: string
    readonly kind: "grant" | "debit"
    readonly amountMicros: number
    readonly reason: string
    readonly model: string | null
    readonly grantId: string | null
    readonly createdAtMs: number
  }>
}): Array<BillingHistoryRow> => {
  const rows: Array<BillingHistoryRow> = []
  const seenGrantIds = new Set<string>()
  for (const grant of input.grants) {
    seenGrantIds.add(grant.grantId)
    rows.push({
      id: `grant:${grant.grantId}`,
      kind: "grant",
      typeLabel: grantTypeToBillingLabel(grant.grantType),
      amountUsdMicros: grant.initialMicros,
      remainingUsdMicros: grant.activeMicros,
      expiresAtMs:
        grant.expiresAtMs > 0 && grant.expiresAtMs < PAYG_NEVER_EXPIRES_AT_MS
          ? grant.expiresAtMs
          : null,
      createdAtMs: grant.grantedAtMs,
      status: grant.expired ? "expired" : grant.grantType === "stripe_topup" ? "paid" : "active",
      reason: grantTypeToBillingLabel(grant.grantType),
      model: null
    })
  }
  for (const entry of input.ledgerEntries) {
    if (entry.kind === "grant" && entry.grantId && seenGrantIds.has(entry.grantId)) {
      continue
    }
    rows.push({
      id: entry.entryId,
      kind: entry.kind,
      typeLabel: entry.kind === "grant" ? "Credit grant" : "Usage invoice",
      amountUsdMicros: entry.amountMicros,
      remainingUsdMicros: null,
      expiresAtMs: null,
      createdAtMs: entry.createdAtMs,
      status: entry.kind === "grant" ? "paid" : "settled",
      reason: entry.reason,
      model: entry.model
    })
  }
  rows.sort((a, b) => b.createdAtMs - a.createdAtMs)
  return rows
}

export const StripeCreditsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const creditLedger = yield* CreditLedgerService
    const gatewayOpt = yield* Effect.serviceOption(GatewayV1Service)
    const gateway = gatewayOpt._tag === "Some" ? gatewayOpt.value : null
    const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
    const teamProjectStore = teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    const resolveBillingContext = (
      principal: { readonly accountId: string; readonly email?: string | undefined; readonly label: string },
      rawTeamId: string
    ) =>
      Effect.gen(function*() {
        const cleanTeam = rawTeamId.trim()
        if (cleanTeam.length === 0) {
          return {
            ok: true as const,
            scope: "personal" as const,
            teamId: null as string | null,
            teamName: null as string | null,
            teamDetails: null,
            billingAccountId: principal.accountId
          }
        }
        if (teamProjectStore !== null) {
          const details = yield* teamProjectStore
            .getTeam(principal.accountId, cleanTeam)
            .pipe(Effect.orElseSucceed(() => null))
          if (details === null) {
            return {
              ok: false as const,
              status: 403,
              error: `You do not have access to team ${cleanTeam}.`
            }
          }
          return {
            ok: true as const,
            scope: "team" as const,
            teamId: details.team.id,
            teamName: details.team.name,
            teamDetails: details,
            billingAccountId: teamCreditAccountId(details.team.id)
          }
        }
        return {
          ok: true as const,
          scope: "team" as const,
          teamId: cleanTeam,
          teamName: null as string | null,
          teamDetails: null,
          billingAccountId: teamCreditAccountId(cleanTeam)
        }
      })

    const loadBillingProfilePayload = (
      principal: { readonly accountId: string; readonly email?: string | undefined; readonly label: string },
      rawTeamId: string,
      limit = 50
    ) =>
      Effect.gen(function*() {
        const ctx = yield* resolveBillingContext(principal, rawTeamId)
        if (!ctx.ok) {
          return { ok: false as const, status: ctx.status, error: ctx.error }
        }
        const nowMs = Date.now()
        const [summary, usage, rawGrants, ledgerPage, accountProfile, billingScopeProfile, autoRechargeRes] =
          yield* Effect.all([
            creditLedger.getAccountSummary(ctx.billingAccountId, nowMs),
            creditLedger.getUsageSummary(ctx.billingAccountId, nowMs),
            creditLedger.listGrants
              ? creditLedger.listGrants(ctx.billingAccountId)
              : Effect.succeed([]),
            creditLedger.listLedgerEntries(ctx.billingAccountId, { limit }),
            creditLedger.getAccountProfile
              ? creditLedger.getAccountProfile(principal.accountId)
              : Effect.succeed(null),
            ctx.scope === "team" && creditLedger.getAccountProfile
              ? creditLedger.getAccountProfile(ctx.billingAccountId)
              : Effect.succeed(null),
            gateway
              ? gateway
                  .getAutoRecharge(ctx.billingAccountId)
                  .pipe(Effect.orElseSucceed(() => null))
              : Effect.succeed(null)
          ])

        const grants: Array<CreditGrantHistoryItem> = rawGrants.flatMap((g) => {
          const evaluated = evaluateStarterGrant(g, nowMs)
          if (!evaluated) return []
          return [
            {
              grantId: g.grantId,
              grantType: g.grantType,
              initialMicros: evaluated.initialMicros,
              remainingMicros: evaluated.remainingMicros,
              activeMicros: evaluated.activeMicros,
              grantedAtMs: g.grantedAtMs,
              expiresAtMs: g.expiresAtMs,
              expired: evaluated.expired,
              exhausted: evaluated.exhausted
            }
          ]
        })

        const history = buildBillingHistoryRows({
          grants,
          ledgerEntries: ledgerPage.entries
        })

        const teamSettings = ctx.teamDetails?.team.settings
        const stripeSecretKey = (yield* readOptCfg("STRIPE_SECRET_KEY")).trim()
        const stripeWebhookSecret = (yield* readOptCfg("STRIPE_WEBHOOK_SECRET")).trim()
        const stripeCustomerId =
          ctx.scope === "team"
            ? (teamSettings?.stripeCustomerId ?? accountProfile?.stripeCustomerId ?? "")
            : (accountProfile?.stripeCustomerId ?? "")
        const paymentMethod =
          stripeSecretKey.length > 0 && stripeCustomerId.length > 0
            ? yield* fetchStripeCustomerDefaultCard(stripeSecretKey, stripeCustomerId)
            : null

        const explicitPlan =
          ctx.scope === "team"
            ? ctx.teamDetails?.team.plan === "enterprise"
              ? "enterprise"
              : ctx.teamDetails?.team.plan === "pro"
                ? "pro"
                : undefined
            : accountProfile?.plan

        const entitlement = evaluateProEntitlement({
          plan: explicitPlan,
          balanceUsdMicros: summary.balanceUsdMicros,
          authMode: auth.mode
        })

        const monthlyBudgetUsdMicros =
          ctx.scope === "team"
            ? (teamSettings?.monthlyBudgetUsdMicros ?? null)
            : (accountProfile?.monthlyBudgetUsdMicros ?? null)

        const subscriptionPlanId =
          summary.subscriptionPlanId ??
          (ctx.scope === "team"
            ? billingScopeProfile?.subscriptionPlanId
            : accountProfile?.subscriptionPlanId) ??
          (entitlement.effectivePlan === "enterprise"
            ? "enterprise"
            : entitlement.effectivePlan === "pro"
              ? "payg"
              : "free")

        const memberSpendCapUsdMicros =
          ctx.scope === "team"
            ? (billingScopeProfile?.memberSpendCapUsdMicros ?? null)
            : (accountProfile?.memberSpendCapUsdMicros ?? null)
        const memberSpendCapUsd =
          memberSpendCapUsdMicros !== null
            ? Math.round((memberSpendCapUsdMicros / USD_MICROS_PER_DOLLAR) * 100) / 100
            : null

        const rateLimits = resolveRateLimitsForPlan({
          plan: entitlement.effectivePlan,
          subscriptionPlanId,
          monthlyBudgetUsdMicros,
          monthSpendUsdMicros: usage.monthUsdMicros
        })

        const billingEmail =
          ctx.scope === "team"
            ? (teamSettings?.billingEmail ?? accountProfile?.billingEmail ?? principal.email ?? null)
            : (accountProfile?.billingEmail ?? principal.email ?? null)

        const billingAddress =
          ctx.scope === "team"
            ? (teamSettings?.billingAddress ?? accountProfile?.billingAddress ?? null)
            : (accountProfile?.billingAddress ?? null)

        const hasExpiringCredits = grants.some(
          (g) => !g.expired && g.activeMicros > 0 && g.expiresAtMs > 0 && g.expiresAtMs < PAYG_NEVER_EXPIRES_AT_MS
        )

        const labelPlan = isRecurringSubscriptionTier(subscriptionPlanId)
          ? subscriptionPlanId
          : entitlement.effectivePlan

        const payload: BillingProfileResponse = {
          accountId: principal.accountId,
          scope: ctx.scope,
          teamId: ctx.teamId,
          teamName: ctx.teamName,
          displayName:
            (accountProfile?.displayName ?? principal.label ?? "").trim() || "Account",
          email: principal.email ?? accountProfile?.email ?? null,
          plan: entitlement.effectivePlan,
          planLabel: formatPlanLabel(labelPlan),
          billingModelLabel: formatBillingModelLabel(labelPlan),
          entitledForPro: entitlement.entitled,
          balanceUsdMicros: summary.balanceUsdMicros,
          nearestExpiryMs: summary.nearestExpiryMs,
          hasExpiringCredits,
          monthSpendUsdMicros: usage.monthUsdMicros,
          billingEmail,
          billingAddress,
          paymentMethod,
          autoRecharge: {
            enabled:
              typeof autoRechargeRes?.enabled === "boolean"
                ? autoRechargeRes.enabled
                : (summary.autoTopUpEnabled ?? false),
            thresholdUsd: autoRechargeRes ? Number(autoRechargeRes.threshold_usd) || 10 : 10,
            rechargeAmountUsd: autoRechargeRes
              ? Number(autoRechargeRes.recharge_amount_usd) || 25
              : 25,
            updatedAtMs:
              typeof autoRechargeRes?.updated_at === "string"
                ? Date.parse(autoRechargeRes.updated_at) || null
                : null
          },
          topUpPresetsUsd: [...USD_CREDIT_TOPUP_PRESETS_USD],
          stripeTopUpConfigured: stripeSecretKey.length > 0 && stripeWebhookSecret.length > 0,
          stripePortalAvailable: stripeSecretKey.length > 0 && stripeCustomerId.length > 0,
          monthlyBudgetUsdMicros,
          memberSpendCapUsd,
          memberSpendCapUsdMicros,
          subscriptionPlanId,
          ...(summary.subscription ? { subscription: summary.subscription } : {}),
          keepGoingOnCredits: summary.keepGoingOnCredits ?? false,
          autoTopUpEnabled: summary.autoTopUpEnabled ?? false,
          ...(summary.usageWindow ? { usageWindow: summary.usageWindow } : {}),
          zdrPreferred:
            ctx.scope === "team"
              ? (teamSettings?.zdrPreferred ?? accountProfile?.zdrPreferred ?? true)
              : (accountProfile?.zdrPreferred ?? true),
          encryptionTier: accountProfile?.encryptionTier ?? "pro_tee",
          offlineSyncPreference: accountProfile?.offlineSyncPreference ?? "selective",
          promptCacheMode: accountProfile?.promptCacheMode ?? "on",
          rateLimits,
          grants,
          history,
          updatedMs: nowMs
        }

        return { ok: true as const, payload }
      })

    return [
      declareRoute(ROUTE_GET_MODE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawTeamId = (url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? "").trim()
          let billingAccountId = principal.accountId
          let activeTeamId: string | null = null
          if (rawTeamId.length > 0) {
            if (teamProjectStore !== null) {
              const details = yield* teamProjectStore
                .getTeam(principal.accountId, rawTeamId)
                .pipe(Effect.orElseSucceed(() => null))
              if (details === null) {
                return yield* jsonResponse(
                  { error: `You do not have access to team ${rawTeamId}.`, code: "forbidden" },
                  403
                )
              }
            }
            activeTeamId = rawTeamId
            billingAccountId = teamCreditAccountId(rawTeamId)
          }
          const summary = yield* creditLedger.getAccountSummary(billingAccountId)
          const entitlement = evaluateProEntitlement({
            balanceUsdMicros: summary.balanceUsdMicros,
            authMode: auth.mode
          })
          const stripeSecretKey = (yield* readOptCfg("STRIPE_SECRET_KEY")).trim()
          const stripeWebhookSecret = (yield* readOptCfg("STRIPE_WEBHOOK_SECRET")).trim()
          return yield* jsonResponse({
            schema: OA_SCHEMA_MODE_STATE,
            track: "pro",
            egressPolicy: "pro_cloud",
            accountPlan: entitlement.effectivePlan,
            entitledForPro: entitlement.entitled,
            syncEnabled: true,
            scope: activeTeamId ? "team" : "personal",
            teamId: activeTeamId,
            usdBalanceMicros: summary.balanceUsdMicros,
            offlineForced: false,
            topUpPresetsUsd: USD_CREDIT_TOPUP_PRESETS_USD,
            stripeTopUpConfigured: stripeSecretKey.length > 0 && stripeWebhookSecret.length > 0
          })
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ error: "Failed to resolve runtime mode.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_GET_BILLING_PROFILE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawTeamId = url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? ""
          const result = yield* loadBillingProfilePayload(principal, rawTeamId)
          if (!result.ok) {
            return yield* jsonResponse({ error: result.error, code: "forbidden" }, result.status)
          }
          return yield* jsonResponse(result.payload, 200)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ error: "Failed to load billing profile.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_PATCH_BILLING_PROFILE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const parsed = Schema.decodeUnknownOption(UpdateBillingProfileRequestSchema)(raw)
          if (parsed._tag === "None") {
            return yield* jsonResponse(
              { error: "Invalid billing profile update payload.", code: "invalid_input" },
              400
            )
          }
          const body = parsed.value
          const cleanTeamId = (body.teamId ?? "").trim()
          const nowMs = Date.now()

          if (body.billingEmail !== undefined && body.billingEmail !== null) {
            const normEmail = body.billingEmail.trim()
            if (normEmail.length > 0 && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
              return yield* jsonResponse(
                { error: "Enter a valid billing email address.", code: "invalid_email" },
                400
              )
            }
          }
          if (
            body.monthlyBudgetUsdMicros !== undefined &&
            body.monthlyBudgetUsdMicros !== null &&
            (!Number.isFinite(body.monthlyBudgetUsdMicros) || body.monthlyBudgetUsdMicros < 0)
          ) {
            return yield* jsonResponse(
              { error: "Monthly spend cap must be a non-negative USD amount.", code: "invalid_budget" },
              400
            )
          }

          if (cleanTeamId.length > 0 && teamProjectStore !== null) {
            const details = yield* teamProjectStore
              .getTeam(principal.accountId, cleanTeamId)
              .pipe(Effect.orElseSucceed(() => null))
            if (details === null) {
              return yield* jsonResponse(
                { error: `You do not have access to team ${cleanTeamId}.`, code: "forbidden" },
                403
              )
            }
            const nextSettings = {
              ...(details.team.settings ?? {}),
              ...(body.billingEmail !== undefined
                ? { billingEmail: body.billingEmail?.trim() || null }
                : {}),
              ...(body.billingAddress !== undefined ? { billingAddress: body.billingAddress } : {}),
              ...(body.monthlyBudgetUsdMicros !== undefined
                ? {
                    monthlyBudgetUsdMicros:
                      body.monthlyBudgetUsdMicros === null || body.monthlyBudgetUsdMicros === 0
                        ? null
                        : Math.trunc(body.monthlyBudgetUsdMicros)
                  }
                : {}),
              ...(body.zdrPreferred !== undefined ? { zdrPreferred: body.zdrPreferred } : {})
            }
            yield* teamProjectStore
              .updateTeam(principal.accountId, cleanTeamId, { settings: nextSettings })
              .pipe(Effect.orElseSucceed(() => null))
          }

          if (
            body.subscriptionPlanId !== undefined &&
            (isRecurringSubscriptionTier(body.subscriptionPlanId) ||
              body.subscriptionPlanId === "enterprise")
          ) {
            const targetId = cleanTeamId.length > 0 ? teamCreditAccountId(cleanTeamId) : principal.accountId
            const currentSub = creditLedger.getSubscriptionState
              ? yield* creditLedger.getSubscriptionState(targetId)
              : null
            if (
              currentSub === null ||
              currentSub.status !== "active" ||
              currentSub.planId !== body.subscriptionPlanId
            ) {
              return yield* jsonResponse(
                {
                  error: "Paid subscription plans require Stripe Checkout or Enterprise provisioning.",
                  code: "paid_plan_requires_checkout"
                },
                402
              )
            }
          }

          if (creditLedger.updateAccountProfile) {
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

            if (
              cleanTeamId.length > 0 &&
              (resolvedMemberCapMicros !== undefined ||
                body.keepGoingOnCredits !== undefined ||
                body.autoTopUpEnabled !== undefined ||
                body.subscriptionPlanId !== undefined)
            ) {
              yield* creditLedger.updateAccountProfile({
                accountId: teamCreditAccountId(cleanTeamId),
                ...(resolvedMemberCapMicros !== undefined
                  ? { memberSpendCapUsdMicros: resolvedMemberCapMicros }
                  : {}),
                ...(body.keepGoingOnCredits !== undefined
                  ? { keepGoingOnCredits: body.keepGoingOnCredits }
                  : {}),
                ...(body.autoTopUpEnabled !== undefined
                  ? { autoTopUpEnabled: body.autoTopUpEnabled }
                  : {}),
                ...(body.subscriptionPlanId !== undefined
                  ? { subscriptionPlanId: body.subscriptionPlanId }
                  : {}),
                updatedMs: nowMs
              })
            }

            yield* creditLedger.updateAccountProfile({
              accountId: principal.accountId,
              ...(principal.email ? { email: principal.email } : {}),
              ...(body.displayName !== undefined
                ? { displayName: body.displayName.trim().slice(0, 80) }
                : {}),
              ...(cleanTeamId.length === 0 && body.billingEmail !== undefined
                ? { billingEmail: body.billingEmail?.trim() || null }
                : {}),
              ...(cleanTeamId.length === 0 && body.billingAddress !== undefined
                ? { billingAddress: body.billingAddress }
                : {}),
              ...(cleanTeamId.length === 0 && body.monthlyBudgetUsdMicros !== undefined
                ? {
                    monthlyBudgetUsdMicros:
                      body.monthlyBudgetUsdMicros === null || body.monthlyBudgetUsdMicros === 0
                        ? null
                        : Math.trunc(body.monthlyBudgetUsdMicros)
                  }
                : {}),
              ...(cleanTeamId.length === 0 && resolvedMemberCapMicros !== undefined
                ? { memberSpendCapUsdMicros: resolvedMemberCapMicros }
                : {}),
              ...(cleanTeamId.length === 0 && body.subscriptionPlanId !== undefined
                ? { subscriptionPlanId: body.subscriptionPlanId }
                : {}),
              ...(cleanTeamId.length === 0 && body.keepGoingOnCredits !== undefined
                ? { keepGoingOnCredits: body.keepGoingOnCredits }
                : {}),
              ...(cleanTeamId.length === 0 && body.autoTopUpEnabled !== undefined
                ? { autoTopUpEnabled: body.autoTopUpEnabled }
                : {}),
              ...(body.zdrPreferred !== undefined ? { zdrPreferred: body.zdrPreferred } : {}),
              ...(body.encryptionTier !== undefined ? { encryptionTier: body.encryptionTier } : {}),
              ...(body.offlineSyncPreference !== undefined
                ? { offlineSyncPreference: body.offlineSyncPreference }
                : {}),
              ...(body.promptCacheMode !== undefined
                ? { promptCacheMode: body.promptCacheMode }
                : {}),
              updatedMs: nowMs
            })
          }

          const reloaded = yield* loadBillingProfilePayload(principal, cleanTeamId)
          if (!reloaded.ok) {
            return yield* jsonResponse({ error: reloaded.error, code: "forbidden" }, reloaded.status)
          }
          return yield* jsonResponse(reloaded.payload, 200)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ error: "Failed to update billing profile.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_BILLING_HISTORY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawTeamId = url.searchParams.get("teamId") ?? url.searchParams.get("team_id") ?? ""
          const rawLimit = Number(url.searchParams.get("limit") ?? "100")
          const limit =
            Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.trunc(rawLimit)) : 100
          const format = (url.searchParams.get("format") ?? "json").trim().toLowerCase()
          const result = yield* loadBillingProfilePayload(principal, rawTeamId, limit)
          if (!result.ok) {
            return yield* jsonResponse({ error: result.error, code: "forbidden" }, result.status)
          }
          if (format === "csv") {
            const csv = formatBillingHistoryCsv(result.payload.history)
            return HttpServerResponse.text(csv, {
              status: 200,
              headers: {
                "content-type": "text/csv; charset=utf-8",
                "content-disposition": 'attachment; filename="openagents-billing-history.csv"',
                "cache-control": "no-store"
              }
            })
          }
          return yield* jsonResponse(
            {
              accountId: result.payload.accountId,
              scope: result.payload.scope,
              teamId: result.payload.teamId,
              balanceUsdMicros: result.payload.balanceUsdMicros,
              grants: result.payload.grants,
              history: result.payload.history
            },
            200
          )
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ error: "Failed to load billing history.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_BILLING_PORTAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = (yield* req.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
            string,
            unknown
          >
          const rawTeamId = typeof raw?.["teamId"] === "string" ? raw["teamId"].trim() : ""
          const stripeSecretKey = (yield* readOptCfg("STRIPE_SECRET_KEY")).trim()
          if (stripeSecretKey.length === 0) {
            return yield* jsonResponse(
              {
                ok: false,
                code: "stripe_not_configured",
                error: "Stripe billing portal is not configured on this server."
              },
              503
            )
          }
          const ctx = yield* resolveBillingContext(principal, rawTeamId)
          if (!ctx.ok) {
            return yield* jsonResponse({ ok: false, code: "forbidden", error: ctx.error }, ctx.status)
          }
          const profile = creditLedger.getAccountProfile
            ? yield* creditLedger.getAccountProfile(principal.accountId)
            : null
          const customerId =
            (ctx.scope === "team"
              ? ctx.teamDetails?.team.settings?.stripeCustomerId
              : profile?.stripeCustomerId) ??
            profile?.stripeCustomerId ??
            ""
          if (!customerId) {
            return yield* jsonResponse(
              {
                ok: false,
                code: "no_stripe_customer",
                error: "Complete your first credit top-up to add a payment method."
              },
              400
            )
          }
          const publicOrigin = (yield* readOptCfg("OA_PUBLIC_ORIGIN", "https://openagents.com")).trim()
          const portalConfigId = (yield* readOptCfg("OA_STRIPE_PORTAL_CONFIG_ID")).trim()
          const rawReturnPath =
            typeof raw?.["returnPath"] === "string" && raw["returnPath"].trim().startsWith("/")
              ? raw["returnPath"].trim()
              : "/settings/billing"
          const returnUrl = resolveSafeRedirectUrl(
            typeof raw?.["returnUrl"] === "string" ? raw["returnUrl"] : undefined,
            publicOrigin,
            rawReturnPath
          )
          const form = new URLSearchParams()
          form.set("customer", customerId)
          form.set("return_url", returnUrl)
          if (portalConfigId.length > 0) {
            form.set("configuration", portalConfigId)
          }
          const resp = yield* effectFetchText("https://api.stripe.com/v1/billing_portal/sessions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${stripeSecretKey}`,
              "content-type": "application/x-www-form-urlencoded"
            },
            body: form.toString()
          }).pipe(Effect.orElseSucceed(() => null))
          if (!resp || !resp.ok) {
            return yield* jsonResponse(
              {
                ok: false,
                code: "stripe_upstream_error",
                error: "Could not open Stripe billing portal."
              },
              502
            )
          }
          const PortalSchema = Schema.fromJsonString(
            Schema.Struct({ url: Schema.optional(Schema.String) })
          )
          const decoded = yield* Schema.decodeUnknownEffect(PortalSchema)(resp.text).pipe(
            Effect.orElseSucceed(() => null)
          )
          if (!decoded?.url) {
            return yield* jsonResponse(
              {
                ok: false,
                code: "stripe_upstream_error",
                error: "Stripe billing portal response missing URL."
              },
              502
            )
          }
          return yield* jsonResponse({ ok: true, url: decoded.url }, 200)
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ ok: false, error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ ok: false, error: "Billing portal request failed.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_REDEEM_CREDITS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const parsed = Schema.decodeUnknownOption(RedeemCodeRequestSchema)(raw)
          if (parsed._tag === "None") {
            return yield* jsonResponse(
              { ok: false, code: "invalid_input", message: "Enter a credit code." },
              400
            )
          }
          const normalizedCode = parsed.value.code.trim().toUpperCase()
          if (normalizedCode.length < 4 || normalizedCode.length > 64) {
            return yield* jsonResponse(
              { ok: false, code: "invalid_code", message: "Invalid or expired code." },
              400
            )
          }
          const ctx = yield* resolveBillingContext(principal, parsed.value.teamId ?? "")
          if (!ctx.ok) {
            return yield* jsonResponse({ ok: false, code: "forbidden", message: ctx.error }, ctx.status)
          }
          const rawPromoJson = yield* readOptCfg("OA_CREDIT_PROMO_CODES_JSON")
          const catalog = parsePromoCodesFromEnv(rawPromoJson)
          const matched = catalog.find(
            (entry) => entry.code.trim().toUpperCase() === normalizedCode
          )
          if (!matched || !Number.isFinite(matched.amountUsd) || matched.amountUsd <= 0) {
            return yield* jsonResponse(
              { ok: false, code: "invalid_code", message: "Invalid or expired code." },
              400
            )
          }
          if (!creditLedger.grantCredits) {
            return yield* jsonResponse(
              { ok: false, code: "ledger_unavailable", message: "Credit redemption unavailable." },
              503
            )
          }
          const codeDigest = crypto
            .createHash("sha256")
            .update(normalizedCode, "utf8")
            .digest("hex")
            .slice(0, 16)
          const nowMs = Date.now()
          const expiryDays =
            typeof matched.expiryDays === "number" &&
            Number.isFinite(matched.expiryDays) &&
            matched.expiryDays > 0
              ? Math.trunc(matched.expiryDays)
              : 90
          const amountMicros = Math.round(matched.amountUsd * USD_MICROS_PER_DOLLAR)
          const grantResult = yield* creditLedger.grantCredits({
            accountId: ctx.billingAccountId,
            ...(ctx.teamId ? { teamId: ctx.teamId, actorAccountId: principal.accountId } : {}),
            grantId: `redeem_${codeDigest}_${ctx.billingAccountId}`,
            amountMicros,
            expiresAtMs: nowMs + expiryDays * 24 * 60 * 60 * 1000,
            grantType: "promo_redeem",
            reason: matched.label?.trim() || "Redeemed credit code",
            nowMs
          })
          if (!grantResult.ok) {
            return yield* jsonResponse(
              {
                ok: false,
                code: grantResult.code ?? "redeem_failed",
                message: grantResult.message ?? "Could not redeem code."
              },
              500
            )
          }
          if (grantResult.alreadyGranted) {
            return yield* jsonResponse(
              {
                ok: false,
                code: "already_redeemed",
                message: "Code already redeemed on this workspace."
              },
              409
            )
          }
          return yield* jsonResponse(
            {
              ok: true,
              grantId: grantResult.grantId,
              amountUsdMicros: grantResult.amountMicros,
              expiresAtMs: grantResult.expiresAtMs,
              balanceUsdMicros: grantResult.status.balanceUsdMicros
            },
            200
          )
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ ok: false, message: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ ok: false, message: "Code redemption failed.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_CREATE_CHECKOUT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
          const parsed = Schema.decodeUnknownOption(CheckoutBodySchema)(raw)
          if (parsed._tag === "None") {
            return yield* jsonResponse(
              { error: "Invalid checkout payload (expected integer amountUsd).", code: "invalid_input" },
              400
            )
          }
          const amountUsd = Math.trunc(parsed.value.amountUsd)
          if (!Number.isFinite(parsed.value.amountUsd) || amountUsd < 5 || amountUsd > 1000 || amountUsd !== parsed.value.amountUsd) {
            return yield* jsonResponse(
              {
                error: "amountUsd must be a whole USD dollar amount between $5 and $1000.",
                code: "invalid_amount",
                presetsUsd: USD_CREDIT_TOPUP_PRESETS_USD
              },
              400
            )
          }

          const stripeSecretKey = (yield* readOptCfg("STRIPE_SECRET_KEY")).trim()
          if (stripeSecretKey.length === 0) {
            return yield* jsonResponse(
              {
                error: "Stripe USD credit checkout is not configured on this server.",
                code: "stripe_not_configured"
              },
              503
            )
          }

          const publicOrigin = (yield* readOptCfg("OA_PUBLIC_ORIGIN", "https://openagents.com")).trim()
          const successUrl = resolveSafeRedirectUrl(
            parsed.value.successUrl,
            publicOrigin,
            "/settings/billing?topup=success"
          )
          const cancelUrl = resolveSafeRedirectUrl(
            parsed.value.cancelUrl,
            publicOrigin,
            "/settings/billing?topup=cancelled"
          )

          const requestedTeamId = (parsed.value.teamId ?? "").trim()
          let billingTeamId: string | undefined
          let teamStripeCustomerId: string | undefined
          if (requestedTeamId.length > 0) {
            if (teamProjectStore !== null) {
              const details = yield* teamProjectStore
                .getTeam(principal.accountId, requestedTeamId)
                .pipe(Effect.orElseSucceed(() => null))
              if (details === null) {
                return yield* jsonResponse(
                  { error: `You do not have access to team ${requestedTeamId}.`, code: "forbidden" },
                  403
                )
              }
              billingTeamId = details.team.id
              teamStripeCustomerId = details.team.settings?.stripeCustomerId
            } else {
              billingTeamId = requestedTeamId
            }
          }

          const accountProfile = creditLedger.getAccountProfile
            ? yield* creditLedger.getAccountProfile(principal.accountId)
            : null
          const stripeCustomerId = teamStripeCustomerId ?? accountProfile?.stripeCustomerId
          const billingEmail =
            (billingTeamId ? undefined : accountProfile?.billingEmail ?? undefined) ??
            principal.email

          const catalog = yield* readStripeCatalogEffect
          const form = buildStripeCheckoutFormBody({
            accountId: principal.accountId,
            ...(billingTeamId ? { teamId: billingTeamId, actorAccountId: principal.accountId } : {}),
            email: billingEmail,
            ...(stripeCustomerId ? { stripeCustomerId } : {}),
            amountUsd,
            successUrl,
            cancelUrl,
            catalog
          })

          const stripeResp = yield* effectFetchText("https://api.stripe.com/v1/checkout/sessions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${stripeSecretKey}`,
              "content-type": "application/x-www-form-urlencoded",
              "idempotency-key": `oa_topup_${principal.accountId}_${amountUsd}_${Math.floor(Date.now() / 15_000)}`
            },
            body: form.toString()
          }).pipe(Effect.orElseSucceed(() => null))

          if (!stripeResp || !stripeResp.ok) {
            return yield* jsonResponse(
              {
                error: "Stripe Checkout session creation failed.",
                code: "stripe_upstream_error",
                status: stripeResp?.status ?? 502
              },
              502
            )
          }

          const StripeCheckoutSessionSchema = Schema.fromJsonString(
            Schema.Struct({
              id: Schema.optional(Schema.String),
              url: Schema.optional(Schema.String)
            })
          )
          const payload = yield* Schema.decodeUnknownEffect(StripeCheckoutSessionSchema)(
            stripeResp.text
          ).pipe(Effect.orElseSucceed(() => null))

          const sessionId = typeof payload?.id === "string" ? payload.id : ""
          const url = typeof payload?.url === "string" ? payload.url : ""
          if (!sessionId || !url) {
            return yield* jsonResponse(
              { error: "Stripe response missing checkout session id or url.", code: "stripe_upstream_error" },
              502
            )
          }

          return yield* jsonResponse({
            ok: true,
            sessionId,
            url,
            amountUsd,
            amountMicros: amountUsd * USD_MICROS_PER_DOLLAR
          })
        }).pipe(
          Effect.catch((err) => {
            if (err instanceof AuthError) {
              return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
            }
            return jsonResponse({ error: "Checkout request failed.", code: "internal_error" }, 500)
          })
        )
      ),

      declareRoute(ROUTE_STRIPE_WEBHOOK, (req) =>
        Effect.gen(function*() {
          const webhookSecret = (yield* readOptCfg("STRIPE_WEBHOOK_SECRET")).trim()
          if (webhookSecret.length === 0) {
            return yield* jsonResponse(
              { error: "Stripe webhook secret is not configured.", code: "stripe_not_configured" },
              503
            )
          }
          const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
          const sigHeader = String(req.headers["stripe-signature"] ?? "")
          const verified = verifyStripeWebhookSignature({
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

          const StripeWebhookEventSchema = Schema.fromJsonString(
            Schema.Record(Schema.String, Schema.Unknown)
          )
          const event = yield* Schema.decodeUnknownEffect(StripeWebhookEventSchema)(rawBody).pipe(
            Effect.orElseSucceed(() => null)
          )
          if (event === null) {
            return yield* jsonResponse({ error: "Malformed JSON body.", code: "invalid_json" }, 400)
          }

          const catalog = yield* readStripeSubscriptionCatalogEffect
          const processed = yield* processVerifiedStripeWebhookEvent({
            event,
            creditLedger,
            catalog
          })
          return yield* jsonResponse(processed.body, processed.status)
        })
      ),

      ...buildSubscriptionRouteHandlers({
        authenticate,
        creditLedger,
        teamProjectStore,
        verifySignature: verifyStripeWebhookSignature
      })
    ]
  })
)
