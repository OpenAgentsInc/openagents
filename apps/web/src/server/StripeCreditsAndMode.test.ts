import crypto from "node:crypto"
import { readEmbeddedCoalescePage } from "@openagentsinc/coalesce"
import { CoalesceApp } from "@openagentsinc/coalesce/server"
import {
  CANONICAL_TREASURY_POOL_KEYS,
  computeGrossMarginTreasuryAllocation,
  deriveTreasuryAllocationUuidV5,
  recordGrossMarginTreasuryAllocationInExplorer,
  recordSwarmSettlementInExplorer,
  TREASURY_POOL_BUG_BOUNTIES,
  TREASURY_POOL_DAVE_TRACES,
  TREASURY_POOL_OPTIMIZATION,
  TREASURY_POOL_ZEALOT_TRAINING
} from "./explorer/explorerChannel1Hooks.ts"
import { ExplorerLedgerService } from "./explorer/ExplorerLedgerService.ts"
import { ConsoleBillingPanel } from "@openagentsinc/ui"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { Html, HtmlServer } from "effect/ui/html"
import { describe, expect, it } from "vitest"
import { AgentReadyRoutes } from "./AgentReadyRoutes.ts"
import { Auth } from "./Auth.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { ImageGenerationService } from "./ImageGenerationService.ts"
import {
  type CreditSubscriptionRpcTransport,
  evaluateCloudPreFlightCreditGate
} from "./lib/creditSubscriptionConvexAdapter.ts"
import { SUBSCRIPTION_CYCLE_MS } from "@openagentsinc/shared/credits.ts"
import {
  buildPricingMarkdown,
  PRICING_TIERS,
  PricingPage,
  renderPricingMainHtml
} from "./pricingPage.ts"
import { ImageGenerationRoutes } from "./routes/imageGenerationRoutes.ts"
import {
  buildStripeCheckoutFormBody,
  buildStripeSubscriptionCheckoutFormBody,
  resolveStripeCatalogFromEnv,
  resolveStripeSubscriptionCatalogFromEnv,
  StripeCreditsRoutes,
  verifyStripeWebhookSignature
} from "./routes/stripeCreditsRoutes.ts"

const FORBIDDEN_BUYER_CRYPTO_RE = /\b(sats|satoshi|bitcoin|btc|lightning|wallet)\b/i

const signStripePayload = (body: string, secret: string, tsSec: number): string => {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${tsSec}.${body}`, "utf8")
    .digest("hex")
  return `t=${tsSec},v1=${sig}`
}

const makeWebHandler = (opts?: {
  readonly explorerLedger?: ReturnType<typeof ExplorerLedgerService.makeMemory> | undefined
}) => {
  const explorer =
    opts?.explorerLedger ?? ExplorerLedgerService.makeMemory({ seedGenesis: false })
  const ledger = CreditLedgerService.makeMemory({
    enforceBalance: true,
    explorerLedger: explorer
  })
  const layer = StripeCreditsRoutes.pipe(
    Layer.provide(
      Layer.mergeAll(
        Auth.layerDev("acct_pro_dev"),
        Layer.succeed(CreditLedgerService, ledger),
        Layer.succeed(ExplorerLedgerService, explorer)
      )
    )
  )
  const { handler, dispose } = HttpRouter.toWebHandler(layer)
  return { handler, dispose, ledger, explorer }
}

describe("Two-Track Mode, Subscription Tiers, Overflow & 25% L0 Treasury (#14459, #15123)", () => {
  it("verifies Stripe HMAC-SHA256 webhook signatures with replay window protection", () => {
    const secret = "whsec_test_123456"
    const body = JSON.stringify({ type: "checkout.session.completed" })
    const now = 1_765_000_000
    const goodSig = signStripePayload(body, secret, now)

    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: goodSig,
        webhookSecret: secret,
        nowSec: now
      })
    ).toEqual({ ok: true })

    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: signStripePayload(body, secret, now - 400),
        webhookSecret: secret,
        nowSec: now
      })
    ).toEqual({ ok: false, reason: "signature_expired" })

    expect(
      verifyStripeWebhookSignature({
        rawBody: body,
        signatureHeader: signStripePayload(body, "whsec_wrong", now),
        webhookSecret: secret,
        nowSec: now
      })
    ).toEqual({ ok: false, reason: "signature_mismatch" })
  })

  it("builds valid Stripe PAYG and recurring subscription Checkout payloads in integer USD micros", () => {
    const form = buildStripeCheckoutFormBody({
      accountId: "acct_pro_1",
      email: "pro@openagents.com",
      amountUsd: 25,
      successUrl: "https://openagents.com/settings?tab=usage&topup=success",
      cancelUrl: "https://openagents.com/settings?tab=usage&topup=cancelled"
    })
    expect(form.get("mode")).toBe("payment")
    expect(form.get("line_items[0][price_data][currency]")).toBe("usd")
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("2500")
    expect(form.get("metadata[accountId]")).toBe("acct_pro_1")
    expect(form.get("metadata[usdMicros]")).toBe("25000000")
    expect(form.get("metadata[grantType]")).toBe("stripe_topup")

    const catalog = resolveStripeCatalogFromEnv({
      OA_STRIPE_PRODUCT_USD_CREDITS_ID: "prod_live_credits",
      OA_STRIPE_PRICE_TOPUP_10_ID: "price_topup_10",
      OA_STRIPE_PRICE_TOPUP_25_ID: "price_topup_25",
      OA_STRIPE_PRICE_TOPUP_50_ID: "price_topup_50",
      OA_STRIPE_PRICE_TOPUP_100_ID: "price_topup_100"
    })

    const presetForm = buildStripeCheckoutFormBody({
      accountId: "acct_pro_1",
      teamId: "team_alpha",
      actorAccountId: "acct_pro_1",
      amountUsd: 25,
      successUrl: "https://openagents.com/settings?tab=usage&topup=success",
      cancelUrl: "https://openagents.com/settings?tab=usage&topup=cancelled",
      catalog
    })
    expect(presetForm.get("line_items[0][price]")).toBe("price_topup_25")
    expect(presetForm.get("line_items[0][quantity]")).toBe("1")
    expect(presetForm.get("metadata[teamId]")).toBe("team_alpha")
    expect(presetForm.get("metadata[usdMicros]")).toBe("25000000")

    const subCatalog = resolveStripeSubscriptionCatalogFromEnv({
      OA_STRIPE_PRODUCT_SUBSCRIPTION_ID: "prod_sub_plans",
      OA_STRIPE_PRICE_PLUS_MONTHLY_ID: "price_plus_20",
      OA_STRIPE_PRICE_SUPER_MONTHLY_ID: "price_super_100",
      OA_STRIPE_PRICE_ULTRA_MONTHLY_ID: "price_ultra_200"
    })
    const superForm = buildStripeSubscriptionCheckoutFormBody({
      accountId: "acct_pro_1",
      teamId: "team_alpha",
      actorAccountId: "acct_pro_1",
      planId: "super",
      keepGoingOnCredits: true,
      successUrl: "https://openagents.com/settings/billing?subscription=success",
      cancelUrl: "https://openagents.com/settings/billing?subscription=cancelled",
      catalog: subCatalog
    })
    expect(superForm.get("mode")).toBe("subscription")
    expect(superForm.get("line_items[0][price]")).toBe("price_super_100")
    expect(superForm.get("metadata[subscriptionPlan]")).toBe("super")
    expect(superForm.get("metadata[monthlyCreditsMicros]")).toBe("110000000")
    expect(superForm.get("metadata[rolloverCapMicros]")).toBe("50000000")
    expect(superForm.get("metadata[keepGoingOnCredits]")).toBe("true")
  })

  it("GET /api/mode returns canonical ModeState and POST /api/credits/checkout fails closed without Stripe key", async () => {
    const prevKey = process.env["STRIPE_SECRET_KEY"]
    const prevWebhook = process.env["STRIPE_WEBHOOK_SECRET"]
    delete process.env["STRIPE_SECRET_KEY"]
    delete process.env["STRIPE_WEBHOOK_SECRET"]
    const { handler, dispose } = makeWebHandler()
    try {
      const modeRes = await handler(new Request("http://localhost/api/mode"))
      expect(modeRes.status).toBe(200)
      const modeBody = (await modeRes.json()) as Record<string, unknown>
      expect(modeBody["schema"]).toBe("openagents.mode.state.v1")
      expect(modeBody["track"]).toBe("pro")
      expect(modeBody["usdBalanceMicros"]).toBe(0)
      expect(modeBody["stripeTopUpConfigured"]).toBe(false)

      const checkoutRes = await handler(
        new Request("http://localhost/api/credits/checkout", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amountUsd: 25 })
        })
      )
      expect(checkoutRes.status).toBe(503)
      const errBody = (await checkoutRes.json()) as Record<string, unknown>
      expect(errBody["code"]).toBe("stripe_not_configured")

      const subCheckoutRes = await handler(
        new Request("http://localhost/api/billing/subscription/checkout", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ planId: "plus" })
        })
      )
      expect(subCheckoutRes.status).toBe(503)
    } finally {
      if (prevKey !== undefined) process.env["STRIPE_SECRET_KEY"] = prevKey
      if (prevWebhook !== undefined) process.env["STRIPE_WEBHOOK_SECRET"] = prevWebhook
      await dispose()
    }
  })

  it("POST /api/webhooks/stripe-credits verifies signature and grants non-expiring PAYG USD credits idempotently", async () => {
    const prevWebhook = process.env["STRIPE_WEBHOOK_SECRET"]
    const secret = "whsec_live_test_credits"
    process.env["STRIPE_WEBHOOK_SECRET"] = secret
    const { handler, dispose, ledger } = makeWebHandler()
    try {
      const payload = JSON.stringify({
        id: "evt_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_001",
            payment_status: "paid",
            amount_total: 2500,
            metadata: {
              accountId: "acct_stripe_1",
              usdMicros: "25000000",
              grantType: "stripe_topup"
            }
          }
        }
      })
      const nowSec = Math.floor(Date.now() / 1000)
      const sig = signStripePayload(payload, secret, nowSec)

      const badRes = await handler(
        new Request("http://localhost/api/webhooks/stripe-credits", {
          method: "POST",
          headers: { "stripe-signature": "t=1,v1=0000" },
          body: payload
        })
      )
      expect(badRes.status).toBe(400)

      const r1 = await handler(
        new Request("http://localhost/api/webhooks/stripe-credits", {
          method: "POST",
          headers: { "stripe-signature": sig },
          body: payload
        })
      )
      expect(r1.status).toBe(200)
      const b1 = (await r1.json()) as Record<string, unknown>
      expect(b1["ok"]).toBe(true)
      expect(b1["alreadyGranted"]).toBe(false)
      expect(b1["balanceUsdMicros"]).toBe(25_000_000)

      const r2 = await handler(
        new Request("http://localhost/api/webhooks/stripe-credits", {
          method: "POST",
          headers: { "stripe-signature": sig },
          body: payload
        })
      )
      expect(r2.status).toBe(200)
      const b2 = (await r2.json()) as Record<string, unknown>
      expect(b2["alreadyGranted"]).toBe(true)
      expect(b2["balanceUsdMicros"]).toBe(25_000_000)

      // PAYG credits never expire even 5 years later
      const fiveYearsLater = Date.now() + 5 * 365 * 86_400_000
      const summary = await Effect.runPromise(
        ledger.getAccountSummary("acct_stripe_1", fiveYearsLater)
      )
      expect(summary.balanceUsdMicros).toBe(25_000_000)
      expect(summary.nearestExpiryMs).toBeNull()
    } finally {
      if (prevWebhook !== undefined) process.env["STRIPE_WEBHOOK_SECRET"] = prevWebhook
      else delete process.env["STRIPE_WEBHOOK_SECRET"]
      await dispose()
    }
  })

  it("handles Plus ($20/$22/$10), Super ($100/$110/$50), and Ultra ($200/$220/$100) recurring webhooks, rollover caps, and idempotent replay", async () => {
    const prevWebhook = process.env["STRIPE_WEBHOOK_SECRET"]
    const secret = "whsec_live_sub_tiers"
    process.env["STRIPE_WEBHOOK_SECRET"] = secret
    const { handler, dispose, ledger } = makeWebHandler()

    const postWebhook = async (eventObj: Record<string, unknown>) => {
      const raw = JSON.stringify(eventObj)
      const nowSec = Math.floor(Date.now() / 1000)
      const sig = signStripePayload(raw, secret, nowSec)
      const res = await handler(
        new Request("http://localhost/api/webhooks/stripe-subscriptions", {
          method: "POST",
          headers: { "stripe-signature": sig },
          body: raw
        })
      )
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }

    try {
      // 1. Plus ($20/mo -> $22.00 grant, $10.00 rollover cap)
      const plusCheckout = await postWebhook({
        id: "evt_plus_cs_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_plus_1",
            mode: "subscription",
            payment_status: "paid",
            subscription: "sub_plus_1",
            invoice: "in_plus_cycle1",
            customer: "cus_plus_1",
            metadata: {
              accountId: "acct_plus_user",
              subscriptionPlan: "plus",
              grantType: "stripe_subscription"
            }
          }
        }
      })
      expect(plusCheckout.status).toBe(200)
      expect(plusCheckout.body["grantedMonthlyMicros"]).toBe(22_000_000)
      expect(plusCheckout.body["rolledOverMicros"]).toBe(0)
      expect(plusCheckout.body["balanceUsdMicros"]).toBe(22_000_000)

      // Duplicate invoice.paid for same `in_plus_cycle1` (different event ID) is idempotent!
      const plusCycle1Dup = await postWebhook({
        id: "evt_plus_inv_1_dup",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_plus_cycle1",
            subscription: "sub_plus_1",
            customer: "cus_plus_1",
            amount_paid: 2000,
            metadata: { accountId: "acct_plus_user", subscriptionPlan: "plus" }
          }
        }
      })
      expect(plusCycle1Dup.status).toBe(200)
      expect(plusCycle1Dup.body["idempotentReplay"]).toBe(true)
      expect(plusCycle1Dup.body["balanceUsdMicros"]).toBe(22_000_000)

      // Spend $5.00 -> $17.00 remaining; renewal caps rollover at $10.00 -> $10 + $22 = $32.00
      await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_plus_user",
          amountMicros: 5_000_000,
          reason: "inference_turn_1"
        })
      )
      const plusCycle2 = await postWebhook({
        id: "evt_plus_inv_2",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_plus_cycle2",
            subscription: "sub_plus_1",
            customer: "cus_plus_1",
            amount_paid: 2000,
            metadata: { accountId: "acct_plus_user", subscriptionPlan: "plus" }
          }
        }
      })
      expect(plusCycle2.status).toBe(200)
      expect(plusCycle2.body["rolledOverMicros"]).toBe(10_000_000)
      expect(plusCycle2.body["grantedMonthlyMicros"]).toBe(22_000_000)
      expect(plusCycle2.body["newSubscriptionBucketMicros"]).toBe(32_000_000)
      expect(plusCycle2.body["balanceUsdMicros"]).toBe(32_000_000)

      // Spend $26.00 -> $6.00 remaining (< $10 cap); renewal rolls over exact $6.00 + $22.00 = $28.00
      await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_plus_user",
          amountMicros: 26_000_000,
          reason: "inference_turn_2"
        })
      )
      const plusCycle3 = await postWebhook({
        id: "evt_plus_inv_3",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_plus_cycle3",
            subscription: "sub_plus_1",
            customer: "cus_plus_1",
            amount_paid: 2000,
            metadata: { accountId: "acct_plus_user", subscriptionPlan: "plus" }
          }
        }
      })
      expect(plusCycle3.body["rolledOverMicros"]).toBe(6_000_000)
      expect(plusCycle3.body["newSubscriptionBucketMicros"]).toBe(28_000_000)

      // 2. Super ($100/mo -> $110.00 grant, $50.00 rollover cap)
      const superCycle1 = await postWebhook({
        id: "evt_super_inv_1",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_super_1",
            subscription: "sub_super_1",
            amount_paid: 10000,
            metadata: { accountId: "acct_super_user", subscriptionPlan: "super" }
          }
        }
      })
      expect(superCycle1.body["grantedMonthlyMicros"]).toBe(110_000_000)
      await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_super_user",
          amountMicros: 30_000_000, // $80 remaining -> capped at $50 rollover
          reason: "super_turn"
        })
      )
      const superCycle2 = await postWebhook({
        id: "evt_super_inv_2",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_super_2",
            subscription: "sub_super_1",
            amount_paid: 10000,
            metadata: { accountId: "acct_super_user", subscriptionPlan: "super" }
          }
        }
      })
      expect(superCycle2.body["rolledOverMicros"]).toBe(50_000_000)
      expect(superCycle2.body["newSubscriptionBucketMicros"]).toBe(160_000_000)

      // 3. Ultra ($200/mo -> $220.00 grant, $100.00 rollover cap) + customer.subscription.updated & deleted
      const ultraCycle1 = await postWebhook({
        id: "evt_ultra_inv_1",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_ultra_1",
            subscription: "sub_ultra_1",
            amount_paid: 20000,
            metadata: { accountId: "acct_ultra_user", subscriptionPlan: "ultra" }
          }
        }
      })
      expect(ultraCycle1.body["grantedMonthlyMicros"]).toBe(220_000_000)
      await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_ultra_user",
          amountMicros: 70_000_000, // $150 remaining -> capped at $100 rollover
          reason: "ultra_turn"
        })
      )
      const ultraCycle2 = await postWebhook({
        id: "evt_ultra_inv_2",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_ultra_2",
            subscription: "sub_ultra_1",
            amount_paid: 20000,
            metadata: { accountId: "acct_ultra_user", subscriptionPlan: "ultra" }
          }
        }
      })
      expect(ultraCycle2.body["rolledOverMicros"]).toBe(100_000_000)
      expect(ultraCycle2.body["newSubscriptionBucketMicros"]).toBe(320_000_000)

      const subUpdated = await postWebhook({
        id: "evt_ultra_sub_upd",
        type: "customer.subscription.updated",
        data: {
          object: {
            id: "sub_ultra_1",
            status: "active",
            cancel_at_period_end: true,
            metadata: { accountId: "acct_ultra_user", subscriptionPlan: "ultra" }
          }
        }
      })
      expect(subUpdated.status).toBe(200)
      const ultraState = await Effect.runPromise(ledger.getSubscriptionState!("acct_ultra_user"))
      expect(ultraState.cancelAtPeriodEnd).toBe(true)
      expect(ultraState.includedCloudAgents).toBe(4)
      expect(ultraState.cloudAgentRamGb).toBe(8)
      expect(ultraState.cloudAgentDiskGb).toBe(100)
      expect(ultraState.perSeatFeeMicros).toBe(0)

      const subDeleted = await postWebhook({
        id: "evt_ultra_sub_del",
        type: "customer.subscription.deleted",
        data: {
          object: {
            id: "sub_ultra_1",
            status: "canceled",
            metadata: { accountId: "acct_ultra_user", subscriptionPlan: "ultra" }
          }
        }
      })
      expect(subDeleted.status).toBe(200)
      const deletedState = await Effect.runPromise(ledger.getSubscriptionState!("acct_ultra_user"))
      expect(deletedState.status).toBe("cancelled")
    } finally {
      if (prevWebhook !== undefined) process.env["STRIPE_WEBHOOK_SECRET"] = prevWebhook
      else delete process.env["STRIPE_WEBHOOK_SECRET"]
      await dispose()
    }
  })

  it("enforces 3-bucket debit order (nearest-expiry promo -> subscription -> keepGoingOnCredits PAYG), pausedReason on invoice.payment_failed, usageWindow.gauges, and autoTopUpEnabled", async () => {
    const now = 1_766_900_000_000
    const autoTopUpEvents: Array<unknown> = []
    const ledger = CreditLedgerService.makeMemory({
      enforceBalance: true,
      onAutoTopUp: (ev) => autoTopUpEvents.push(ev)
    })

    // Seed Bucket 1: $2.00 promo expiring in 5d + $3.00 promo expiring in 10d
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId: "acct_buckets",
        grantId: "promo_10d",
        amountMicros: 3_000_000,
        expiresAtMs: now + 10 * 86_400_000,
        grantType: "launch_v1_starter_5",
        bucket: "promo",
        nowMs: now
      })
    )
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId: "acct_buckets",
        grantId: "promo_5d",
        amountMicros: 2_000_000,
        expiresAtMs: now + 5 * 86_400_000,
        grantType: "promo_redeem",
        bucket: "promo",
        nowMs: now
      })
    )

    // Seed Bucket 2: Plus subscription ($22.00) with keepGoingOnCredits: false, autoTopUpEnabled: true
    await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "evt_b_1",
        invoiceId: "in_b_1",
        accountId: "acct_buckets",
        planId: "plus",
        keepGoingOnCredits: false,
        nowMs: now
      })
    )
    await Effect.runPromise(
      ledger.updateSubscriptionSettings!({
        accountId: "acct_buckets",
        autoTopUpEnabled: true,
        nowMs: now
      })
    )

    // Seed Bucket 3: $25.00 PAYG top-up
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId: "acct_buckets",
        grantId: "payg_25",
        amountMicros: 25_000_000,
        expiresAtMs: 0,
        grantType: "stripe_topup",
        bucket: "payg",
        nowMs: now
      })
    )

    // Debit $4.00 -> drains $2.00 5d promo first, then $2.00 of 10d promo ($1.00 promo left)
    const d1 = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_buckets",
        amountMicros: 4_000_000,
        reason: "step_1",
        nowMs: now + 1_000
      })
    )
    expect(d1.ok).toBe(true)
    expect(d1.debitedByBucket).toEqual({
      promoMicros: 4_000_000,
      subscriptionMicros: 0,
      paygMicros: 0
    })
    const grantsAfterD1 = await Effect.runPromise(ledger.listGrants!("acct_buckets"))
    expect(grantsAfterD1.find((g) => g.grantId === "promo_5d")?.remainingMicros).toBe(0)
    expect(grantsAfterD1.find((g) => g.grantId === "promo_10d")?.remainingMicros).toBe(1_000_000)

    // Debit $10.00 -> drains remaining $1.00 promo + $9.00 subscription ($13.00 sub left)
    const d2 = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_buckets",
        amountMicros: 10_000_000,
        reason: "step_2",
        nowMs: now + 2_000
      })
    )
    expect(d2.ok).toBe(true)
    expect(d2.debitedByBucket).toEqual({
      promoMicros: 1_000_000,
      subscriptionMicros: 9_000_000,
      paygMicros: 0
    })

    // Attempt $15.00 (> $13.00 sub) while keepGoingOnCredits === false -> structured 402 + autoTopUp trigger!
    const dBlocked = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_buckets",
        amountMicros: 15_000_000,
        reason: "step_3_blocked",
        nowMs: now + 3_000
      })
    )
    expect(dBlocked.ok).toBe(false)
    expect(dBlocked.status).toBe(402)
    expect(dBlocked.code).toBe("subscription_credits_exhausted")
    expect(dBlocked.keepGoingOnCredits).toBe(false)
    expect(dBlocked.autoTopUpTriggered).toBe(true)
    expect(autoTopUpEvents.length).toBe(1)

    // Failed renewal (`invoice.payment_failed`) stamps pausedReason: "payment_required"
    const failedRes = await Effect.runPromise(
      ledger.applySubscriptionStatusWebhook!({
        eventId: "evt_fail_1",
        eventType: "invoice.payment_failed",
        accountId: "acct_buckets",
        nowMs: now + 4_000
      })
    )
    expect(failedRes.pausedReason).toBe("payment_required")
    expect(failedRes.status.spendableUsdMicros).toBe(0)
    expect(
      failedRes.status.usageWindow?.gauges.find((g) => g.id === "subscription_included")?.paused
    ).toBe(true)

    // Even a $1.00 turn is blocked while subscription is paused and keepGoingOnCredits === false
    const dPausedBlocked = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_buckets",
        amountMicros: 1_000_000,
        reason: "step_4_paused_blocked",
        nowMs: now + 5_000
      })
    )
    expect(dPausedBlocked.ok).toBe(false)
    expect(dPausedBlocked.status).toBe(402)

    // Enable `keepGoingOnCredits: true` -> PAYG bucket ($25.00) serves turns while subscription stays paused!
    await Effect.runPromise(
      ledger.updateSubscriptionSettings!({
        accountId: "acct_buckets",
        keepGoingOnCredits: true,
        nowMs: now + 6_000
      })
    )
    const dPaygWhilePaused = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_buckets",
        amountMicros: 5_000_000,
        reason: "step_5_payg_overflow",
        nowMs: now + 7_000
      })
    )
    expect(dPaygWhilePaused.ok).toBe(true)
    expect(dPaygWhilePaused.debitedByBucket).toEqual({
      promoMicros: 0,
      subscriptionMicros: 0,
      paygMicros: 5_000_000
    })
    const summaryAfterPayg = await Effect.runPromise(
      ledger.getAccountSummary("acct_buckets", now + 7_000)
    )
    expect(summaryAfterPayg.subscriptionRemainingMicros).toBe(13_000_000)
    expect(summaryAfterPayg.paygRemainingMicros).toBe(20_000_000)
  })

  it("enforces team memberSpendCapUsd with $0 per-seat headcount charges and 75%/95% alerts", async () => {
    const now = Date.UTC(2026, 11, 28, 10, 0, 0)
    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })

    // Fund team `team_zero_seat` with Super ($110.00) + $200.00 PAYG and $100.00 per-member cap
    await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "evt_team_1",
        invoiceId: "in_team_1",
        accountId: "team:team_zero_seat",
        teamId: "team_zero_seat",
        planId: "super",
        keepGoingOnCredits: true,
        nowMs: now
      })
    )
    await Effect.runPromise(
      ledger.grantTeamCredits!({
        teamId: "team_zero_seat",
        grantId: "team_payg_200",
        amountMicros: 200_000_000,
        expiresAtMs: now + 365 * 86_400_000,
        nowMs: now
      })
    )
    const subSummary = await Effect.runPromise(
      ledger.updateSubscriptionSettings!({
        accountId: "acct_owner",
        teamId: "team_zero_seat",
        memberSpendCapUsdMicros: 100_000_000, // $100.00 / member / month
        nowMs: now
      })
    )
    expect(subSummary.perSeatFeeMicros).toBe(0)

    // Member 1 spends $75.00 -> triggers 75% alert
    const m1Turn1 = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_member_1",
        teamId: "team_zero_seat",
        amountMicros: 75_000_000,
        reason: "member1_turn1",
        nowMs: now + 1_000
      })
    )
    expect(m1Turn1.ok).toBe(true)
    expect(m1Turn1.memberSpendAlerts?.map((a) => a.thresholdPct)).toEqual([75])

    // Member 1 spends $21.00 (total $96.00) -> triggers 95% alert (75% not duplicated)
    const m1Turn2 = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_member_1",
        teamId: "team_zero_seat",
        amountMicros: 21_000_000,
        reason: "member1_turn2",
        nowMs: now + 2_000
      })
    )
    expect(m1Turn2.ok).toBe(true)
    expect(m1Turn2.memberSpendAlerts?.map((a) => a.thresholdPct)).toEqual([95])

    // Member 1 attempts $5.00 ($101.00 > $100.00 cap) -> blocked with 402 member_spend_cap_exceeded
    const m1Blocked = await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_member_1",
        teamId: "team_zero_seat",
        amountMicros: 5_000_000,
        reason: "member1_over_cap",
        nowMs: now + 3_000
      })
    )
    expect(m1Blocked.ok).toBe(false)
    expect(m1Blocked.status).toBe(402)
    expect(m1Blocked.code).toBe("member_spend_cap_exceeded")

    // Unlimited additional seats ($0 headcount tax): 20 distinct teammates can spend under their own caps
    for (let seat = 2; seat <= 6; seat += 1) {
      const seatDebit = await Effect.runPromise(
        ledger.deduct({
          accountId: `acct_member_${seat}`,
          teamId: "team_zero_seat",
          amountMicros: 10_000_000,
          reason: `seat_${seat}_turn`,
          nowMs: now + seat * 1_000
        })
      )
      expect(seatDebit.ok).toBe(true)
    }

    const allTeamAlerts = await Effect.runPromise(ledger.listMemberSpendAlerts!("team_zero_seat"))
    expect(allTeamAlerts.map((a) => a.thresholdPct)).toEqual([75, 95, 100])
  })

  it("allocates 25% gross margin via zero-dust Hamilton rounding into all 4 L0 Explorer pools with UUIDv5 idempotency, excluding 70/20/10 plugins & Pylon N-leg splits", async () => {
    const now = 1_766_910_000_000
    const explorer = ExplorerLedgerService.makeMemory({ seedGenesis: false })

    // 1. Odd integer gross margin conservation check (`0` dust loss across 4 pools)
    const oddPlan = computeGrossMarginTreasuryAllocation({
      anchorSeed: "epoch:2026-12-28T00",
      realizedCloudRevenueMicros: 100_000_019,
      upstreamCogsMicros: 60_000_000 // margin = 40_000_019 -> 25% earmark = 10_000_004
    })
    expect(oddPlan.eligible).toBe(true)
    expect(oddPlan.earmarkUsdMicros).toBe(10_000_004)
    expect(oddPlan.legs.map((l) => l.poolKey)).toEqual([...CANONICAL_TREASURY_POOL_KEYS])
    const sumAllocatedUsd = oddPlan.legs.reduce((acc, l) => acc + l.allocatedUsdMicros, 0)
    expect(sumAllocatedUsd).toBe(oddPlan.earmarkUsdMicros)
    expect(deriveTreasuryAllocationUuidV5("epoch:2026-12-28T00")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )

    // 2. Excludes direct 70/20/10 plugin calls and Pylon N-leg swarm splits
    const pluginExcluded = computeGrossMarginTreasuryAllocation({
      anchorSeed: "plugin_call_1",
      realizedCloudRevenueMicros: 50_000_000,
      upstreamCogsMicros: 0,
      txKind: "capability_x402_split"
    })
    expect(pluginExcluded.eligible).toBe(false)
    expect(pluginExcluded.earmarkUsdMicros).toBe(0)

    const swarmExcluded = computeGrossMarginTreasuryAllocation({
      anchorSeed: "swarm_call_1",
      realizedCloudRevenueMicros: 50_000_000,
      upstreamCogsMicros: 0,
      pylonSwarmSplit: true
    })
    expect(swarmExcluded.eligible).toBe(false)
    expect(swarmExcluded.earmarkUsdMicros).toBe(0)

    // 3. Writes conserved L0_public_full ExplorerTransaction row & respects UUIDv5 idempotency
    const rec1 = await Effect.runPromise(
      recordGrossMarginTreasuryAllocationInExplorer(explorer, {
        anchorSeed: "invoice:in_super_margin_1",
        realizedCloudRevenueMicros: 100_000_000,
        upstreamCogsMicros: 20_000_000, // $80 margin -> $20 earmark (20_000_000 micros)
        nowMs: now,
        buyerAccountId: "acct_zdr_enterprise",
        buyerProfile: {
          accountId: "acct_zdr_enterprise",
          zdrPreferred: true,
          encryptionTier: "pro_tee",
          updatedMs: now
        }
      })
    )
    expect(rec1.recorded).toBe(true)
    expect(rec1.created).toBe(true)
    expect(rec1.plan.earmarkUsdMicros).toBe(20_000_000)

    // Replay of identical anchorSeed is UUIDv5-idempotent (`created: false`)
    const rec1Replay = await Effect.runPromise(
      recordGrossMarginTreasuryAllocationInExplorer(explorer, {
        anchorSeed: "invoice:in_super_margin_1",
        realizedCloudRevenueMicros: 100_000_000,
        upstreamCogsMicros: 20_000_000,
        nowMs: now + 500
      })
    )
    expect(rec1Replay.recorded).toBe(true)
    expect(rec1Replay.created).toBe(false)
    expect(rec1Replay.txId).toBe(rec1.txId)

    const pubTx = await Effect.runPromise(explorer.getPublicTransaction(rec1.txId!))
    expect(pubTx).not.toBeNull()
    expect(pubTx!.conservationVerified).toBe(true)
    expect(pubTx!.disclosureLevel).toBe("L0_public_full")
    expect(pubTx!.realBitcoinMoved).toBe(false)
    // ZDR buyer identity never leaks into public L0 treasury row
    expect(JSON.stringify(pubTx)).not.toContain("acct_zdr_enterprise")

    const creditPoolMap = new Map(
      pubTx!.legs.filter((l) => l.direction === "credit").map((l) => [l.actorKey, l.amountUsdMicros])
    )
    expect(creditPoolMap.get(TREASURY_POOL_DAVE_TRACES)).toBe(6_000_000)
    expect(creditPoolMap.get(TREASURY_POOL_ZEALOT_TRAINING)).toBe(8_000_000)
    expect(creditPoolMap.get(TREASURY_POOL_BUG_BOUNTIES)).toBe(3_000_000)
    expect(creditPoolMap.get(TREASURY_POOL_OPTIMIZATION)).toBe(3_000_000)

    // 4. Downstream verified Spark L2 Bitcoin treasury funding (`realBitcoinMoved: true`, 0 sat dust loss)
    const sparkRec = await Effect.runPromise(
      recordGrossMarginTreasuryAllocationInExplorer(explorer, {
        anchorSeed: "spark_sweep:2026-12-28",
        realizedCloudRevenueMicros: 200_000_000,
        upstreamCogsMicros: 40_000_000,
        sparkTransferId: "spark_treasury_sweep_001",
        settledSats: 1_003,
        nowMs: now + 10_000
      })
    )
    expect(sparkRec.recorded).toBe(true)
    const sparkTx = await Effect.runPromise(explorer.getPublicTransaction(sparkRec.txId!))
    expect(sparkTx!.realBitcoinMoved).toBe(true)
    expect(sparkTx!.rail).toBe("spark_l2")
    expect(sparkTx!.conservationVerified).toBe(true)
    const totalPoolSats = sparkTx!.legs
      .filter((l) => l.direction === "credit")
      .reduce((acc, l) => acc + (l.amountSats ?? 0), 0)
    expect(totalPoolSats).toBe(1_003)
  })

  it("GET/PATCH /api/billing/profile, POST /api/credits/redeem, GET /api/billing/history CSV, and POST /api/billing/portal work end-to-end", async () => {
    const prevPromo = process.env["OA_CREDIT_PROMO_CODES_JSON"]
    const prevKey = process.env["STRIPE_SECRET_KEY"]
    process.env["OA_CREDIT_PROMO_CODES_JSON"] = JSON.stringify([
      { code: "PROLAUNCH25", amountUsd: 25, expiryDays: 60, label: "Launch promo" }
    ])
    delete process.env["STRIPE_SECRET_KEY"]
    const { handler, dispose } = makeWebHandler()
    try {
      const initialRes = await handler(new Request("http://localhost/api/billing/profile"))
      expect(initialRes.status).toBe(200)
      const initial = (await initialRes.json()) as Record<string, unknown>
      expect(initial["plan"]).toBe("pro")
      expect(initial["balanceUsdMicros"]).toBe(0)

      const patchRes = await handler(
        new Request("http://localhost/api/billing/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            displayName: "Chris David",
            billingEmail: "billing@openagents.com",
            billingAddress: {
              line1: "548 Market St",
              city: "San Francisco",
              state: "CA",
              postalCode: "94104",
              country: "US"
            },
            monthlyBudgetUsdMicros: 250_000_000,
            memberSpendCapUsd: 75,
            keepGoingOnCredits: true,
            zdrPreferred: true,
            encryptionTier: "pro_tee",
            promptCacheMode: "on"
          })
        })
      )
      expect(patchRes.status).toBe(200)
      const patched = (await patchRes.json()) as Record<string, unknown>
      expect(patched["displayName"]).toBe("Chris David")
      expect(patched["billingEmail"]).toBe("billing@openagents.com")
      expect(patched["monthlyBudgetUsdMicros"]).toBe(250_000_000)
      expect(patched["memberSpendCapUsd"]).toBe(75)
      expect(patched["keepGoingOnCredits"]).toBe(true)
      expect(patched["zdrPreferred"]).toBe(true)

      const goodPromo = await handler(
        new Request("http://localhost/api/credits/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: "prolaunch25" })
        })
      )
      expect(goodPromo.status).toBe(200)

      const dupPromo = await handler(
        new Request("http://localhost/api/credits/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: "PROLAUNCH25" })
        })
      )
      expect(dupPromo.status).toBe(409)

      const csvRes = await handler(new Request("http://localhost/api/billing/history?format=csv"))
      expect(csvRes.status).toBe(200)
      const csvText = await csvRes.text()
      expect(csvText).toContain("Type,Amount (USD),Remaining (USD)")
      expect(csvText).toContain("Redeemed credit,25.0000,25.0000")

      const portalRes = await handler(
        new Request("http://localhost/api/billing/portal", { method: "POST" })
      )
      expect(portalRes.status).toBe(503)
    } finally {
      if (prevPromo !== undefined) process.env["OA_CREDIT_PROMO_CODES_JSON"] = prevPromo
      else delete process.env["OA_CREDIT_PROMO_CODES_JSON"]
      if (prevKey !== undefined) process.env["STRIPE_SECRET_KEY"] = prevKey
      else delete process.env["STRIPE_SECRET_KEY"]
      await dispose()
    }
  })

  it("renders React-free Coalesce PricingPage (psionic | darklit | arcade) and ConsoleBillingPanel with strictly USD credits and zero crypto terms", async () => {
    expect(PRICING_TIERS.map((t) => t.id)).toEqual([
      "free",
      "plus",
      "super",
      "ultra",
      "payg",
      "enterprise"
    ])

    const pricingApp = CoalesceApp.define({
      name: "pricing-test-app",
      config: { assetVersion: "v1" },
      routes: (router) => {
        router.get("/pricing", (ctx) => {
          const url = new URL(ctx.request.url, "http://localhost")
          const rawTheme = url.searchParams.get("theme")
          const activeTheme =
            rawTheme === "darklit" || rawTheme === "arcade" ? rawTheme : ("psionic" as const)
          return PricingPage.render(ctx, { activeTheme })
        })
      }
    })

    for (const theme of ["psionic", "darklit", "arcade"] as const) {
      const ssrRes = await pricingApp.handle(
        new Request(`http://localhost:3000/pricing?theme=${theme}`)
      )
      expect(ssrRes.status).toBe(200)
      const html = await ssrRes.text()
      expect(html).toContain('id="__COALESCE_PAGE__"')
      expect(html).toContain('data-color-theme="psionic"')
      expect(html).toContain(`data-active-theme="${theme}"`)
      expect(html).toContain("$20")
      expect(html).toContain("$100")
      expect(html).toContain("$200")
      expect(html).not.toMatch(FORBIDDEN_BUYER_CRYPTO_RE)
      expect(html).not.toMatch(/\bSign[ -][Ii]n\b/)
      const embedded = readEmbeddedCoalescePage(html)
      expect(embedded._tag).toBe("Some")
    }

    // X-Coalesce JSON visit
    const visitRes = await pricingApp.handle(
      new Request("http://localhost:3000/pricing?theme=arcade", {
        headers: { "X-Coalesce": "true", "X-Coalesce-Version": "v1" }
      })
    )
    expect(visitRes.status).toBe(200)
    expect(visitRes.headers.get("X-Coalesce")).toBe("true")
    const visitJson = (await visitRes.json()) as Record<string, unknown>
    expect(visitJson["component"]).toBe("PricingPage")

    const staticPricingHtml = renderPricingMainHtml("psionic")
    const pricingMd = buildPricingMarkdown()
    expect(staticPricingHtml).not.toMatch(FORBIDDEN_BUYER_CRYPTO_RE)
    expect(pricingMd).not.toMatch(FORBIDDEN_BUYER_CRYPTO_RE)

    const BillingTestRoot = Html.component({
      name: "BillingTestRoot",
      model: Schema.Struct({}),
      message: Schema.Never
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        ConsoleBillingPanel(h, {
          balanceUsdMicros: 42_000_000,
          planLabel: "Super",
          billingModelLabel: "$100 / month",
          subscriptionPlanId: "super",
          keepGoingOnCredits: true,
          pausedReason: "payment_required",
          rolledOverUsdMicros: 20_000_000,
          rolloverCapUsdMicros: 50_000_000,
          memberSpendCapUsdMicros: 75_000_000,
          memberMonthSpendUsdMicros: 60_000_000,
          planSelectorOpen: true,
          memberCapOpen: true,
          autoRecharge: {
            enabled: true,
            thresholdUsd: 10,
            rechargeAmountUsd: 25,
            updatedAtMs: null
          },
          history: []
        })
    })
    const billingSsr = await Effect.runPromise(HtmlServer.renderToHtml(BillingTestRoot, {}))
    expect(billingSsr.html).toContain("Keep going on credits")
    expect(billingSsr.html).toContain("Rollover credits")
    expect(billingSsr.html).toContain("Member spend cap")
    expect(billingSsr.html).toContain("Plus $20")
    expect(billingSsr.html).toContain("Super $100")
    expect(billingSsr.html).toContain("Ultra $200")
    expect(billingSsr.html).not.toMatch(FORBIDDEN_BUYER_CRYPTO_RE)
  })

  it("carries unused credits across real billing-period boundaries (nowMs >= periodEndMs) and dunning retries (Rev3 #1, Chal1 BUG-2)", async () => {
    const t0Sec = 1_770_000_000
    const periodDaysSec = 30 * 86_400
    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })

    // Cycle 1: Plus ($22.00) active [t0, t0 + 30d)
    const c1 = await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "evt_real_boundary_1",
        invoiceId: "in_real_boundary_1",
        accountId: "acct_boundary",
        planId: "plus",
        currentPeriodStartMs: t0Sec * 1_000,
        currentPeriodEndMs: (t0Sec + periodDaysSec) * 1_000,
        nowMs: t0Sec * 1_000
      })
    )
    expect(c1.status.balanceUsdMicros).toBe(22_000_000)

    // Spend $5.00 mid-cycle -> $17.00 left
    await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_boundary",
        amountMicros: 5_000_000,
        reason: "mid_cycle_turn",
        nowMs: (t0Sec + 86_400) * 1_000
      })
    )

    // Cycle 2 arrives AFTER cycle 1 periodEndMs (`nowMs = periodEndMs + 12_000`): MUST roll over $10.00 cap!
    const c2StartSec = t0Sec + periodDaysSec
    const c2EndSec = c2StartSec + periodDaysSec
    const c2 = await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "evt_real_boundary_2",
        invoiceId: "in_real_boundary_2",
        accountId: "acct_boundary",
        planId: "plus",
        currentPeriodStartMs: c2StartSec * 1_000,
        currentPeriodEndMs: c2EndSec * 1_000,
        nowMs: c2StartSec * 1_000 + 12_000
      })
    )
    expect(c2.rolledOverMicros).toBe(10_000_000)
    expect(c2.grantedMonthlyMicros).toBe(22_000_000)
    expect(c2.newSubscriptionBucketMicros).toBe(32_000_000)

    // Spend $26.00 -> $6.00 left; simulate dunning failure at c2EndSec + 1h, then retry paid 3 days later
    await Effect.runPromise(
      ledger.deduct({
        accountId: "acct_boundary",
        amountMicros: 26_000_000,
        reason: "cycle2_turn",
        nowMs: (c2StartSec + 86_400) * 1_000
      })
    )
    await Effect.runPromise(
      ledger.applySubscriptionStatusWebhook!({
        eventId: "evt_dunning_fail",
        eventType: "invoice.payment_failed",
        accountId: "acct_boundary",
        nowMs: (c2EndSec + 3_600) * 1_000
      })
    )
    const c3Retry = await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "evt_real_boundary_3_retry",
        invoiceId: "in_real_boundary_3",
        accountId: "acct_boundary",
        planId: "plus",
        currentPeriodStartMs: c2EndSec * 1_000,
        currentPeriodEndMs: (c2EndSec + periodDaysSec) * 1_000,
        nowMs: (c2EndSec + 3 * 86_400) * 1_000
      })
    )
    expect(c3Retry.rolledOverMicros).toBe(6_000_000)
    expect(c3Retry.newSubscriptionBucketMicros).toBe(28_000_000)
  })

  it("fails closed on $0 and partial-balance debits and blocks unpaid plan self-upgrades via PATCH routes (Chal1 BUG-1, BUG-3)", async () => {
    const { handler, dispose, ledger } = makeWebHandler()
    try {
      // 1. $0 account deduct MUST return ok: false, 402 insufficient_credits, deductedMicros: 0
      const zeroDebit = await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_zero_funds",
          amountMicros: 20_000,
          reason: "plugin_cap_hold:test"
        })
      )
      expect(zeroDebit.ok).toBe(false)
      expect(zeroDebit.status).toBe(402)
      expect(zeroDebit.code).toBe("insufficient_credits")
      expect(zeroDebit.errorCode).toBe("insufficient_credits")
      expect(zeroDebit.deductedMicros).toBe(0)

      // 2. Partial balance ($0.01) attempting $0.05 debit MUST fail closed atomically without draining $0.01
      await Effect.runPromise(
        ledger.grantCredits!({
          accountId: "acct_partial_funds",
          grantId: "g_partial_1",
          amountMicros: 10_000,
          expiresAtMs: 0,
          bucket: "payg"
        })
      )
      const partialDebit = await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_partial_funds",
          amountMicros: 50_000,
          reason: "strict_hold"
        })
      )
      expect(partialDebit.ok).toBe(false)
      expect(partialDebit.status).toBe(402)
      expect(partialDebit.deductedMicros).toBe(0)
      const remainingAfterReject = await Effect.runPromise(
        ledger.getAccountSummary("acct_partial_funds")
      )
      expect(remainingAfterReject.balanceUsdMicros).toBe(10_000)

      // 3. Unpaid self-upgrades via PATCH /api/billing/subscription and PATCH /api/billing/profile are rejected (402)
      for (const paidPlan of ["plus", "super", "ultra", "enterprise"]) {
        const subPatch = await handler(
          new Request("http://localhost/api/billing/subscription", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ planId: paidPlan })
          })
        )
        expect(subPatch.status).toBe(402)
        const subBody = (await subPatch.json()) as Record<string, unknown>
        expect(subBody["code"]).toBe("paid_plan_requires_checkout")
      }

      const profUpgrade = await handler(
        new Request("http://localhost/api/billing/profile", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subscriptionPlanId: "ultra" })
        })
      )
      expect(profUpgrade.status).toBe(402)

      // Safe user preference updates still succeed (200)
      const safePatch = await handler(
        new Request("http://localhost/api/billing/subscription", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ keepGoingOnCredits: true, memberSpendCapUsd: 120, autoTopUpEnabled: true })
        })
      )
      expect(safePatch.status).toBe(200)
    } finally {
      await dispose()
    }
  })

  it("enforces CreditLedgerService.makeConvex parity, pre-flight spendableUsdMicros/memberSpendCapUsd gates, treasury bucket honesty, and live /pricing mount (Rev3 #2, #4, #6, #7, A8)", async () => {
    const now = 1_771_000_000_000
    const explorer = ExplorerLedgerService.makeMemory({ seedGenesis: false })

    // 1. Minimal stateful CreditSubscriptionRpcTransport mock proving makeConvex parity
    const convexGrants = new Map<string, Array<{ readonly grantId: string; amountMicros: number; remainingMicros: number; readonly expiresAtMs: number; readonly grantType: string }>>()
    const mockConvex: CreditSubscriptionRpcTransport = {
      query: <T = unknown>(fn: string, args: Record<string, unknown> = {}) =>
        Effect.sync(() => {
          const acct = String(args["accountId"] ?? "")
          const list = convexGrants.get(acct) ?? []
          const active = list.filter((g) => g.remainingMicros > 0 && (g.expiresAtMs === 0 || g.expiresAtMs > now))
          const bal = active.reduce((s, g) => s + g.remainingMicros, 0)
          if (fn === "accounts:getAccountSummaryInternal") {
            return {
              accountId: acct,
              plan: "pro",
              balanceUsdMicros: bal,
              lifetimeGrantedMicros: bal,
              lifetimeUsedMicros: 0,
              nearestExpiryMs: null,
              activeGrantCount: active.length
            } as unknown as T
          }
          if (fn === "accounts:listAccountGrantsInternal" || fn === "accounts:listCreditGrantsInternal") {
            return list.map((g) => ({
              accountId: acct,
              grantId: g.grantId,
              grantType: g.grantType,
              initialMicros: g.amountMicros,
              amountMicros: g.amountMicros,
              remainingMicros: g.remainingMicros,
              issuedAtMs: now,
              expiresAtMs: g.expiresAtMs
            })) as unknown as T
          }
          return null as unknown as T
        }),
      mutation: <T = unknown>(fn: string, args: Record<string, unknown> = {}) =>
        Effect.sync(() => {
          const acct = String(args["accountId"] ?? "")
          const list = convexGrants.get(acct) ?? []
          if (fn === "accounts:grantCreditsInternal") {
            const amt = Number(args["amountMicros"] ?? 0)
            list.push({
              grantId: String(args["grantId"]),
              amountMicros: amt,
              remainingMicros: amt,
              expiresAtMs: Number(args["expiresAtMs"] ?? 0),
              grantType: String(args["grantType"] ?? "stripe_topup")
            })
            convexGrants.set(acct, list)
            const bal = list.reduce((s, g) => s + g.remainingMicros, 0)
            return { granted: true, alreadyGranted: false, amountMicros: amt, balanceUsdMicros: bal, expiresAtMs: Number(args["expiresAtMs"] ?? 0) } as unknown as T
          }
          if (fn === "accounts:deductCreditsInternal") {
            let need = Number(args["amountMicros"] ?? 0)
            let deducted = 0
            for (const g of list) {
              if (need <= 0) break
              const take = Math.min(g.remainingMicros, need)
              g.remainingMicros -= take
              deducted += take
              need -= take
            }
            const bal = list.reduce((s, g) => s + g.remainingMicros, 0)
            return { ok: deducted >= Number(args["amountMicros"] ?? 0), deductedMicros: deducted, balanceUsdMicros: bal, nearestExpiryMs: null, alreadyDeducted: false } as unknown as T
          }
          return { ok: true } as unknown as T
        })
    }

    const convexLedger = CreditLedgerService.makeConvex(mockConvex, {
      enforceBalance: true,
      explorerLedger: explorer
    })
    const cvxSub = await Effect.runPromise(
      convexLedger.applySubscriptionRenewalWebhook!({
        eventId: "evt_cvx_1",
        invoiceId: "in_cvx_1",
        accountId: "acct_cvx",
        planId: "super",
        keepGoingOnCredits: false,
        nowMs: now
      })
    )
    expect(cvxSub.status.subscription?.planId).toBe("super")
    await Effect.runPromise(
      convexLedger.applySubscriptionStatusWebhook!({
        eventId: "evt_cvx_fail",
        eventType: "invoice.payment_failed",
        accountId: "acct_cvx",
        nowMs: now + 1_000
      })
    )
    const cvxState = await Effect.runPromise(convexLedger.getSubscriptionState!("acct_cvx", now + 1_000))
    expect(cvxState.pausedReason).toBe("payment_required")
    expect(cvxState.spendableUsdMicros).toBe(0)

    // 2. Pre-flight gate & live ImageGenerationRoutes block paused subscription even when raw PAYG balance > 0
    await Effect.runPromise(
      convexLedger.grantCredits!({
        accountId: "acct_cvx",
        grantId: "g_cvx_payg",
        amountMicros: 25_000_000,
        expiresAtMs: 0,
        grantType: "stripe_topup",
        nowMs: now + 1_500
      })
    )
    const preflightPaused = await Effect.runPromise(
      evaluateCloudPreFlightCreditGate({
        creditLedger: convexLedger,
        billingAccountId: "acct_cvx",
        actorAccountId: "acct_cvx",
        billingTeamId: null,
        requiredMicros: 40_000,
        nowMs: now + 2_000
      })
    )
    expect(preflightPaused.blocked).toBe(true)
    if (preflightPaused.blocked) {
      expect(preflightPaused.status).toBe(402)
    }

    let upstreamImageCalled = false
    const bearerAuthLayer = Layer.succeed(Auth, {
      mode: "required" as const,
      sessionSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      readCookie: () => null,
      resolveHeaders: () =>
        Effect.succeed({
          accountId: "acct_cvx",
          kind: "person" as const,
          authMethod: "bearer" as const,
          label: "acct_cvx",
          email: "cvx@openagents.com"
        })
    })
    const imgLayer = ImageGenerationRoutes.pipe(
      Layer.provide(
        Layer.mergeAll(
          HttpServer.layerServices,
          bearerAuthLayer,
          Layer.succeed(CreditLedgerService, convexLedger),
          ImageGenerationService.layer({
            upstreamExecutor: () => {
              upstreamImageCalled = true
              return Effect.die("should not execute upstream when spendableUsdMicros === 0")
            }
          })
        )
      )
    )
    const imgApp = HttpRouter.toWebHandler(imgLayer)
    try {
      const imgBlocked = await imgApp.handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: "Blocked preflight image" })
        })
      )
      expect(imgBlocked.status).toBe(402)
      expect(upstreamImageCalled).toBe(false)
    } finally {
      await imgApp.dispose()
    }

    // 3. Treasury double-count & realBitcoinMoved honesty (Rev3 #7, Chal1 BUG-4/BUG-6, Rev6 #3c)
    const memExplorer = ExplorerLedgerService.makeMemory({ seedGenesis: false })
    const memLedger = CreditLedgerService.makeMemory({ enforceBalance: true, explorerLedger: memExplorer })
    await Effect.runPromise(
      memLedger.grantCredits!({
        accountId: "acct_treasury_honest",
        grantId: "g_promo_free",
        amountMicros: 5_000_000,
        expiresAtMs: now + 86_400_000,
        grantType: "launch_v1_starter_5",
        bucket: "promo",
        nowMs: now
      })
    )
    await Effect.runPromise(
      memLedger.applySubscriptionRenewalWebhook!({
        eventId: "evt_tr_sub_1",
        invoiceId: "in_tr_sub_1",
        accountId: "acct_treasury_honest",
        planId: "plus",
        nowMs: now
      })
    )
    // Drain $5 promo + $10 subscription: MUST NOT create a second treasury earmark!
    await Effect.runPromise(
      memLedger.deduct({
        accountId: "acct_treasury_honest",
        amountMicros: 15_000_000,
        upstreamCogsMicros: 3_000_000,
        revenueKind: "cloud_inference",
        reason: "sub_and_promo_turn",
        nowMs: now + 500
      })
    )
    const txAfterSubSpend = await Effect.runPromise(memExplorer.listTransactions({ limit: 50 }))
    const earmarksAfterSub = txAfterSubSpend.items.filter((t) =>
      t.summary.includes("Gross-margin treasury earmarked")
    )
    // Only the 1 invoice.paid earmark exists (0 debit-time double-counts on promo/subscription!)
    expect(earmarksAfterSub).toHaveLength(1)

    // Unverified placeholder sparkTransferIds ("pending", "none", "x") MUST set realBitcoinMoved: false
    for (const fakeSpark of ["pending", "none", "unsettled", "x"]) {
      const unverified = await Effect.runPromise(
        recordGrossMarginTreasuryAllocationInExplorer(memExplorer, {
          anchorSeed: `fake_spark_${fakeSpark}`,
          realizedCloudRevenueMicros: 50_000_000,
          upstreamCogsMicros: 10_000_000,
          sparkTransferId: fakeSpark,
          settledSats: 500,
          nowMs: now + 1_000
        })
      )
      const tx = await Effect.runPromise(memExplorer.getPublicTransaction(unverified.txId!))
      expect(tx!.realBitcoinMoved).toBe(false)
      expect(tx!.rail).toBe("oa_usd_credits")
    }

    // Verified Spark swarm settlement sets realBitcoinMoved: true & conserved msat legs (Rev6 #3c)
    await Effect.runPromise(
      recordSwarmSettlementInExplorer(
        memExplorer,
        {
          receiptId: "rcpt_swm_verified_spark_1",
          buyerAccountId: "acct_buyer_swm",
          stages: [{ stageIdx: 0, operatorAccountId: "node_alpha", weightBytes: 1_024 }],
          loraRoyaltyBps: 0,
          promptTokens: 1_000,
          cachedTokens: 0,
          completionTokens: 500,
          verdict: "pass",
          sparkTransferId: "spark_verified_99887766"
        },
        {
          ok: true,
          idempotentReplay: false,
          receiptId: "rcpt_swm_verified_spark_1",
          verdict: "pass",
          buyerAccountId: "acct_buyer_swm",
          buyerDebitedMicros: 100_000,
          buyerBalanceAfterMicros: 900_000,
          buyerBalanceFormatted: "$0.90",
          plan: {
            schema: "openagents.pay.usd-credit.v1",
            totalBuyerDebitMicros: 100_000,
            effectiveBuyerDebitMicros: 100_000,
            buyerRefundMicros: 0,
            remainderDustMicros: 0,
            stageWorkerMicros: [90_000],
            coordinatorMicros: 0,
            validatorMicros: 0,
            loraAuthorMicros: 0,
            platformFeeMicros: 10_000,
            conserved: true
          },
          legs: [
            {
              legKey: "rcpt_swm_verified_spark_1:worker:0",
              role: "worker",
              stageIdx: 0,
              recipientAccountId: "node_alpha",
              allocatedMicros: 90_000,
              paidMicros: 90_000,
              withheldMicros: 0,
              status: "credited"
            },
            {
              legKey: "rcpt_swm_verified_spark_1:platform:0",
              role: "platform",
              stageIdx: 0,
              recipientAccountId: null,
              allocatedMicros: 10_000,
              paidMicros: 10_000,
              withheldMicros: 0,
              status: "retained_platform"
            }
          ],
          totalCreditedMicros: 100_000,
          totalWithheldMicros: 0,
          settledAtMs: now + 2_000
        }
      )
    )
    const swmList = await Effect.runPromise(memExplorer.listTransactions({ limit: 50 }))
    const swmTx = swmList.items.find((t) => t.txKind === "pylon_swarm_nleg_settlement")
    expect(swmTx?.realBitcoinMoved).toBe(true)
    expect(swmTx?.rail).toBe("x402_dual_rail")

    // 4. Live AgentReadyRoutes GET /pricing serves <main> + CoalescePage SSR + X-Coalesce JSON
    const readyApp = HttpRouter.toWebHandler(AgentReadyRoutes.pipe(Layer.provide(HttpServer.layerServices)))
    try {
      const htmlRes = await readyApp.handler(new Request("http://localhost/pricing?theme=darklit"))
      expect(htmlRes.status).toBe(200)
      const html = await htmlRes.text()
      expect(html).toContain("<main>")
      expect(html).toContain('id="__COALESCE_PAGE__"')
      expect(html).toContain('data-active-theme="darklit"')

      const coalesceJsonRes = await readyApp.handler(
        new Request("http://localhost/pricing?theme=arcade", {
          headers: { "X-Coalesce": "true", "X-Coalesce-Version": "v1" }
        })
      )
      expect(coalesceJsonRes.status).toBe(200)
      const coalesceJson = (await coalesceJsonRes.json()) as Record<string, unknown>
      expect(coalesceJson["component"]).toBe("PricingPage")
    } finally {
      await readyApp.dispose()
    }
  })

  it("prevents Cycle 1 -> Cycle 2 -> mid-cycle upgrade phantom double-rollover, prevents usage-rollup pollution on early grant retirement, and enforces memberSpendCapUsd past 205 team turns (Chal1 R2-BUG-1, R2-BUG-2, Rev3 #2)", async () => {
    const T0 = Date.UTC(2026, 11, 1, 0, 0, 0)
    const c1End = T0 + SUBSCRIPTION_CYCLE_MS
    const c2End = c1End + SUBSCRIPTION_CYCLE_MS
    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })

    // 1a. Cycle 1 ($17 unused) -> Cycle 2 at c1End ($10 rolled + $22 = $32) -> exhaust $32 -> mid-cycle Super upgrade MUST roll 0!
    await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "e1",
        invoiceId: "in1",
        accountId: "u_roll",
        planId: "plus",
        currentPeriodStartMs: T0,
        currentPeriodEndMs: c1End,
        nowMs: T0
      })
    )
    await Effect.runPromise(
      ledger.deduct({ accountId: "u_roll", amountMicros: 5_000_000, reason: "t1", nowMs: T0 + 1_000 })
    )
    const c2 = await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "e2",
        invoiceId: "in2",
        accountId: "u_roll",
        planId: "plus",
        currentPeriodStartMs: c1End,
        currentPeriodEndMs: c2End,
        nowMs: c1End
      })
    )
    expect(c2.rolledOverMicros).toBe(10_000_000)
    await Effect.runPromise(
      ledger.deduct({ accountId: "u_roll", amountMicros: 32_000_000, reason: "t2", nowMs: c1End + 1_000 })
    )
    const up = await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "e3",
        invoiceId: "in3",
        accountId: "u_roll",
        planId: "super",
        currentPeriodStartMs: c1End,
        currentPeriodEndMs: c2End,
        nowMs: c1End + 2_000
      })
    )
    expect(up.rolledOverMicros).toBe(0)
    expect(up.newSubscriptionBucketMicros).toBe(110_000_000)

    // 1b. Early mid-cycle upgrade must NOT write a customer debit ledger entry or inflate getUsageSummary()!
    await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "eu1",
        invoiceId: "inu1",
        accountId: "u_usage",
        planId: "plus",
        currentPeriodStartMs: T0,
        currentPeriodEndMs: c1End,
        nowMs: T0
      })
    )
    await Effect.runPromise(
      ledger.deduct({ accountId: "u_usage", amountMicros: 5_000_000, reason: "real_turn", nowMs: T0 + 1_000 })
    )
    await Effect.runPromise(
      ledger.applySubscriptionRenewalWebhook!({
        eventId: "eu2",
        invoiceId: "inu2",
        accountId: "u_usage",
        planId: "super",
        currentPeriodStartMs: T0,
        currentPeriodEndMs: c1End,
        nowMs: T0 + 2_000
      })
    )
    const usage = await Effect.runPromise(ledger.getUsageSummary("u_usage", T0 + 3_000))
    expect(usage.lifetimeUsdMicros).toBe(5_000_000)
    expect(usage.monthUsdMicros).toBe(5_000_000)
    const ledgerPage = await Effect.runPromise(ledger.listLedgerEntries("u_usage", { limit: 50 }))
    const debitEntries = ledgerPage.entries.filter((e) => e.kind === "debit")
    expect(debitEntries.length).toBe(1)
    expect(debitEntries[0]?.reason).toBe("real_turn")

    // 2. memberSpendCapUsd must hold past 205 intervening team ledger entries in the same UTC month!
    await Effect.runPromise(
      ledger.grantTeamCredits!({
        teamId: "t_cap",
        grantId: "gt1",
        amountMicros: 500_000_000,
        expiresAtMs: T0 + 365 * 86_400_000,
        nowMs: T0
      })
    )
    await Effect.runPromise(
      ledger.updateSubscriptionSettings!({
        accountId: "owner",
        teamId: "t_cap",
        memberSpendCapUsdMicros: 1_000_000,
        nowMs: T0
      })
    )
    const aliceFirst = await Effect.runPromise(
      ledger.deduct({ accountId: "alice", teamId: "t_cap", amountMicros: 1_000_000, reason: "a1", nowMs: T0 + 1 })
    )
    expect(aliceFirst.ok).toBe(true)
    for (let i = 1; i <= 205; i += 1) {
      await Effect.runPromise(
        ledger.deduct({
          accountId: `m_${i % 25}`,
          teamId: "t_cap",
          amountMicros: 10_000,
          reason: `m${i}`,
          nowMs: T0 + 10 + i
        })
      )
    }
    const after205 = await Effect.runPromise(
      ledger.deduct({ accountId: "alice", teamId: "t_cap", amountMicros: 750_000, reason: "a2", nowMs: T0 + 500 })
    )
    expect(after205.ok).toBe(false)
    expect(after205.status).toBe(402)
    expect(after205.code).toBe("member_spend_cap_exceeded")

    const preflightAfter205 = await Effect.runPromise(
      evaluateCloudPreFlightCreditGate({
        creditLedger: ledger,
        billingAccountId: "team:t_cap",
        billingTeamId: "t_cap",
        actorAccountId: "alice",
        requiredMicros: 1_000,
        nowMs: T0 + 600
      })
    )
    expect(preflightAfter205.blocked).toBe(true)
    if (preflightAfter205.blocked) {
      expect(preflightAfter205.body["code"]).toBe("member_spend_cap_exceeded")
    }
  })
})
