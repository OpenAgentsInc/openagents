import crypto from "node:crypto"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { describe, expect, it } from "vitest"
import { Auth } from "./Auth.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import {
  buildStripeCheckoutFormBody,
  resolveStripeCatalogFromEnv,
  StripeCreditsRoutes,
  verifyStripeWebhookSignature
} from "./routes/stripeCreditsRoutes.ts"

const signStripePayload = (body: string, secret: string, tsSec: number): string => {
  const sig = crypto
    .createHmac("sha256", secret)
    .update(`${tsSec}.${body}`, "utf8")
    .digest("hex")
  return `t=${tsSec},v1=${sig}`
}

const makeWebHandler = () => {
  const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
  const layer = StripeCreditsRoutes.pipe(
    Layer.provide(
      Layer.mergeAll(
        Auth.layerDev("acct_pro_dev"),
        Layer.succeed(CreditLedgerService, ledger)
      )
    )
  )
  const { handler, dispose } = HttpRouter.toWebHandler(layer)
  return { handler, dispose, ledger }
}

describe("Two-Track Mode & Stripe USD Credits (Wave T1, #14459)", () => {
  it("verifies Stripe HMAC-SHA256 webhook signatures with replay window protection", () => {
    const secret = "whsec_test_123456"
    const body = JSON.stringify({ type: "checkout.session.completed" })
    const now = 1_765_000_000
    const goodSig = signStripePayload(body, secret, now)

    expect(
      verifyStripeWebhookSignature({ rawBody: body, signatureHeader: goodSig, webhookSecret: secret, nowSec: now })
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

  it("builds valid Stripe Checkout form payloads encoding integer USD micros and Alchemy catalog price/product IDs", () => {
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

    // Preset amount uses pre-created Price ID (zero inline price_data/product_data writes on rk_live_*)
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
    expect(presetForm.get("line_items[0][price_data][product_data][name]")).toBeNull()
    expect(presetForm.get("metadata[teamId]")).toBe("team_alpha")
    expect(presetForm.get("metadata[usdMicros]")).toBe("25000000")

    // Custom whole-dollar amount references catalog Product ID (zero products_write required)
    const customForm = buildStripeCheckoutFormBody({
      accountId: "acct_pro_1",
      amountUsd: 15,
      successUrl: "https://openagents.com/settings?tab=usage&topup=success",
      cancelUrl: "https://openagents.com/settings?tab=usage&topup=cancelled",
      catalog
    })
    expect(customForm.get("line_items[0][price]")).toBeNull()
    expect(customForm.get("line_items[0][price_data][product]")).toBe("prod_live_credits")
    expect(customForm.get("line_items[0][price_data][unit_amount]")).toBe("1500")
    expect(customForm.get("line_items[0][price_data][product_data][name]")).toBeNull()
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

      const badAmt = await handler(
        new Request("http://localhost/api/credits/checkout", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amountUsd: 2 })
        })
      )
      expect(badAmt.status).toBe(400)
    } finally {
      if (prevKey !== undefined) process.env["STRIPE_SECRET_KEY"] = prevKey
      if (prevWebhook !== undefined) process.env["STRIPE_WEBHOOK_SECRET"] = prevWebhook
      await dispose()
    }
  })

  it("POST /api/webhooks/stripe-credits verifies signature and grants USD credits idempotently", async () => {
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

      // Bad signature rejected
      const badRes = await handler(
        new Request("http://localhost/api/webhooks/stripe-credits", {
          method: "POST",
          headers: { "stripe-signature": "t=1,v1=0000" },
          body: payload
        })
      )
      expect(badRes.status).toBe(400)

      // First valid webhook credits $25.00 (25_000_000 micros)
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

      // Replay of same session is idempotent (balance remains $25.00, not $50.00)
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

      const summary = await Effect.runPromise(ledger.getAccountSummary("acct_stripe_1"))
      expect(summary.balanceUsdMicros).toBe(25_000_000)
    } finally {
      if (prevWebhook !== undefined) {
        process.env["STRIPE_WEBHOOK_SECRET"] = prevWebhook
      } else {
        delete process.env["STRIPE_WEBHOOK_SECRET"]
      }
      await dispose()
    }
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
      expect(patched["zdrPreferred"]).toBe(true)

      // Invalid promo code fails closed
      const badPromo = await handler(
        new Request("http://localhost/api/credits/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: "NOPE999" })
        })
      )
      expect(badPromo.status).toBe(400)

      // Valid promo code grants $25 once
      const goodPromo = await handler(
        new Request("http://localhost/api/credits/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: "prolaunch25" })
        })
      )
      expect(goodPromo.status).toBe(200)
      const goodBody = (await goodPromo.json()) as Record<string, unknown>
      expect(goodBody["ok"]).toBe(true)
      expect(goodBody["balanceUsdMicros"]).toBe(25_000_000)

      // Re-redeeming same code returns 409 already_redeemed
      const dupPromo = await handler(
        new Request("http://localhost/api/credits/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: "PROLAUNCH25" })
        })
      )
      expect(dupPromo.status).toBe(409)

      // Billing history CSV export returns valid CSV with redeemed credit row
      const csvRes = await handler(new Request("http://localhost/api/billing/history?format=csv"))
      expect(csvRes.status).toBe(200)
      expect(csvRes.headers.get("content-type")).toContain("text/csv")
      const csvText = await csvRes.text()
      expect(csvText).toContain("Type,Amount (USD),Remaining (USD)")
      expect(csvText).toContain("Redeemed credit,25.0000,25.0000")

      // Billing portal fails closed cleanly without Stripe key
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
})
