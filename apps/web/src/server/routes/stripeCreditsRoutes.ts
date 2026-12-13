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
import { resolveBillingAccountId, teamCreditAccountId } from "@openagentsinc/shared/credits.ts"
import { Auth, AuthError } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { effectFetchText } from "../http/effectHttp.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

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
const STRIPE_TOPUP_TTL_MS = 365 * 24 * 60 * 60 * 1000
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

export const STRIPE_CREDITS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_MODE,
  ROUTE_CREATE_CHECKOUT,
  ROUTE_STRIPE_WEBHOOK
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
  if (input.email && input.email.trim().length > 0) {
    params.set("customer_email", input.email.trim())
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

export const StripeCreditsRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const creditLedger = yield* CreditLedgerService
    const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
    const teamProjectStore = teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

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
            "/settings?tab=usage&topup=success"
          )
          const cancelUrl = resolveSafeRedirectUrl(
            parsed.value.cancelUrl,
            publicOrigin,
            "/settings?tab=usage&topup=cancelled"
          )

          const requestedTeamId = (parsed.value.teamId ?? "").trim()
          let billingTeamId: string | undefined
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
            } else {
              billingTeamId = requestedTeamId
            }
          }

          const catalog = yield* readStripeCatalogEffect
          const form = buildStripeCheckoutFormBody({
            accountId: principal.accountId,
            ...(billingTeamId ? { teamId: billingTeamId, actorAccountId: principal.accountId } : {}),
            email: principal.email,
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

          const eventType = typeof event?.["type"] === "string" ? event["type"] : ""
          if (eventType !== "checkout.session.completed") {
            return yield* jsonResponse({ ok: true, ignored: true, eventType })
          }

          const dataObj =
            event && typeof event["data"] === "object" && event["data"] !== null
              ? ((event["data"] as Record<string, unknown>)["object"] as Record<string, unknown> | undefined)
              : undefined
          const sessionId = typeof dataObj?.["id"] === "string" ? dataObj["id"].trim() : ""
          const paymentStatus =
            typeof dataObj?.["payment_status"] === "string" ? dataObj["payment_status"].trim() : ""
          const metadata =
            dataObj && typeof dataObj["metadata"] === "object" && dataObj["metadata"] !== null
              ? (dataObj["metadata"] as Record<string, unknown>)
              : {}
          const grantType = typeof metadata["grantType"] === "string" ? metadata["grantType"].trim() : ""
          const accountId =
            typeof metadata["accountId"] === "string"
              ? metadata["accountId"].trim()
              : typeof dataObj?.["client_reference_id"] === "string"
                ? dataObj["client_reference_id"].trim()
                : ""
          const amountMicrosRaw = Number(metadata["usdMicros"] ?? 0)
          const amountTotalCents = Number(dataObj?.["amount_total"] ?? 0)
          const derivedMicros =
            Number.isFinite(amountTotalCents) && amountTotalCents > 0
              ? Math.trunc(amountTotalCents) * 10_000
              : Math.trunc(amountMicrosRaw)

          if (paymentStatus !== "paid" || grantType !== "stripe_topup") {
            return yield* jsonResponse({ ok: true, ignored: true, paymentStatus, grantType })
          }
          if (!sessionId || !accountId || !Number.isFinite(derivedMicros) || derivedMicros <= 0) {
            return yield* jsonResponse(
              { error: "Missing required Stripe top-up metadata.", code: "invalid_metadata" },
              400
            )
          }
          if (!creditLedger.grantCredits) {
            return yield* jsonResponse(
              { error: "Credit ledger grant handler unavailable.", code: "ledger_unavailable" },
              503
            )
          }

          const metadataTeamId =
            typeof metadata["teamId"] === "string" ? metadata["teamId"].trim() : ""
          const metadataActorId =
            typeof metadata["actorAccountId"] === "string" ? metadata["actorAccountId"].trim() : ""
          const now = Date.now()
          const result = yield* creditLedger.grantCredits({
            accountId: metadataTeamId.length > 0 ? teamCreditAccountId(metadataTeamId) : accountId,
            ...(metadataTeamId.length > 0 ? { teamId: metadataTeamId } : {}),
            ...(metadataActorId.length > 0 ? { actorAccountId: metadataActorId } : {}),
            grantId: `stripe_cs_${sessionId}`,
            amountMicros: derivedMicros,
            expiresAtMs: now + STRIPE_TOPUP_TTL_MS,
            grantType: "stripe_topup",
            reason:
              metadataTeamId.length > 0
                ? `Stripe Team USD credit top-up (${sessionId})`
                : `Stripe USD credit top-up (${sessionId})`,
            nowMs: now
          })
          if (!result.ok) {
            return yield* jsonResponse(
              { error: result.message ?? "Credit grant failed.", code: result.code ?? "grant_failed" },
              500
            )
          }
          return yield* jsonResponse({
            ok: true,
            grantId: result.grantId,
            alreadyGranted: result.alreadyGranted,
            amountMicros: result.amountMicros,
            balanceUsdMicros: result.status.balanceUsdMicros
          })
        })
      )
    ]
  })
)
