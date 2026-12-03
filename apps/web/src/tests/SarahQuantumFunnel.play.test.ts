// @vitest-environment happy-dom
// Firm reason: 6 (Vitest HtmlPlay end-to-end UI flow test for SarahPage at /sarah).
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import type { VoiceWebSocketLike } from "@openagentsinc/voice"
import {
  SarahPage,
  setSarahVoiceTestOverrides
} from "../client/pages/SarahPage.ts"
import { SarahHostedBroker } from "../server/hosted/HostedSeams.ts"
import { SarahRoutes } from "../server/routes/sarahRoutes.ts"
import { SarahFunnelService } from "../server/SarahFunnelService.ts"

class MockGeminiLiveSocket implements VoiceWebSocketLike {
  readyState = 0
  readonly sent: Array<Record<string, unknown>> = []
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>()

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(
      type,
      list.filter((fn) => fn !== listener)
    )
  }

  send(data: string): void {
    const parsed = JSON.parse(data) as Record<string, unknown>
    this.sent.push(parsed)
    if (parsed["setup"]) {
      queueMicrotask(() => {
        this.emit("message", { data: JSON.stringify({ setupComplete: {} }) })
      })
    }
  }

  close(): void {
    this.readyState = 3
    this.emit("close", { code: 1000, reason: "closed" })
  }

  open(): void {
    this.readyState = 1
    this.emit("open", {})
  }

  receive(payload: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(payload) })
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev)
    }
  }
}

function makeSarahTestWebHandler() {
  const notifications: Array<{ readonly kind: string; readonly email: string | null; readonly summary: string }> = []

  const testBrokerLayer = Layer.succeed(
    SarahHostedBroker,
    SarahHostedBroker.of({
      mode: "hosted",
      isVoiceConfigured: () => true,
      mintVoiceToken: ({ voiceName }) =>
        Effect.succeed({
          ok: true as const,
          authToken: "auth_tokens/ephemeral-sarah-single-use",
          expiresAt: "2026-12-03T21:00:00Z",
          model: "gemini-4-live",
          voiceName,
          mode: "live" as const
        }),
      createPaymentLink: ({ quote }) =>
        Effect.succeed({
          ok: true as const,
          url: `https://checkout.stripe.com/c/pay/cs_live_${quote.quoteRef}`,
          mode: "live" as const
        }),
      sendLeadOrBriefNotification: (input) =>
        Effect.sync(() => {
          notifications.push({
            kind: input.kind,
            email: input.email,
            summary: input.summary
          })
          return {
            emailedVisitor: Boolean(input.email && input.kind === "brief_requested"),
            notifiedFounder: true,
            mode: "live" as const
          }
        })
    })
  )

  const funnelLayer = Layer.effect(
    SarahFunnelService,
    Effect.gen(function*() {
      const broker = yield* SarahHostedBroker
      return SarahFunnelService.make(broker, {
        signingSecret: "test-sarah-play-signing-secret-32b!",
        probeOpts: {
          lookupFn: async () => [{ address: "136.68.142.56", family: 4 }],
          rawHandshakeFn: async ({ servername }) =>
            servername === "legacy.example.com"
              ? { tlsVersion: "TLSv1.3", cipherSuite: "TLS_AES_256_GCM_SHA384", groupCode: 0x001d }
              : { tlsVersion: "TLSv1.3", cipherSuite: "TLS_AES_128_GCM_SHA256", groupCode: 0x11ec }
        }
      })
    })
  ).pipe(Layer.provide(testBrokerLayer))

  const appLayer = SarahRoutes.pipe(
    Layer.provide(Layer.mergeAll(testBrokerLayer, funnelLayer, HttpServer.layerServices))
  )

  return {
    ...HttpRouter.toWebHandler(appLayer),
    notifications
  }
}

describe("SarahPage Interactive Voice & Funnel UI (/sarah)", () => {
  it.effect(
    "drives SarahPage end-to-end: opt-in Gemini 4 Live voice, NON_BLOCKING TLS probe & scorecard tools, <=$10k Stripe USD link, and >$10k founder escalation",
    () =>
      Effect.gen(function*() {
        const { handler, dispose, notifications } = makeSarahTestWebHandler()
        const originalFetch = globalThis.fetch
        const socketBox: { current: MockGeminiLiveSocket | null } = { current: null }
        const flushAsync = Effect.gen(function*() {
          yield* Effect.promise(
            () => new Promise<void>((resolve) => setTimeout(resolve, 25))
          )
          yield* TestHost.settle
        })

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          const fullUrl = new URL(rawUrl, "https://openagents.com")
          const headers = new Headers(init?.headers)
          return handler(
            new Request(fullUrl.toString(), {
              method: init?.method ?? "GET",
              headers,
              ...(init?.body !== undefined ? { body: init.body } : {})
            })
          )
        }) as typeof fetch

        setSarahVoiceTestOverrides({
          enableMic: false,
          createWebSocket: () => {
            const ws = new MockGeminiLiveSocket()
            socketBox.current = ws
            queueMicrotask(() => ws.open())
            return ws
          }
        })

        try {
          const play = yield* HtmlPlay.make(SarahPage, {})
          yield* flushAsync

          // 1. Disclosed AI badge & Employee Authority Card visible immediately; mic NOT auto-opened
          yield* play.expect(Locator.testId("sarah-ai-disclosure-badge")).toExist()
          yield* play.expect(Locator.testId("sarah-employee-card")).toExist()
          yield* play.expect(Locator.text("Self-Close Ceiling: $10,000 USD")).toExist()

          // 2. Visitor asks a casual stack question via text without filling out any form
          yield* play.type(
            Locator.testId("sarah-voice-prompt-input"),
            "We run fintech Go APIs behind AWS ALB with classical TLS, Postgres VARCHAR keys, and RS256 JWT cookies for 7 years."
          )
          yield* play.click(Locator.testId("sarah-voice-prompt-send"))
          yield* flushAsync
          yield* play.expect(Locator.text("High HNDL Urgency")).toExist()
          yield* play.expect(Locator.testId("sarah-triggered-traps")).toExist()

          // 3. Visitor clicks Start Talking with Sarah -> connects Gemini 4 Live via ephemeral token
          yield* play.click(Locator.testId("sarah-voice-connect-btn"))
          yield* flushAsync
          yield* play.expect(Locator.text("Live with Sarah (Sulafat)")).toExist()
          assert.isNotNull(socketBox.current)

          // 4. Gemini 4 Live invokes parallel NON_BLOCKING tools (probe_domain_pq_tls + deal_rules_evaluate)
          socketBox.current.receive({
            toolCall: {
              functionCalls: [
                {
                  id: "call-probe-1",
                  name: "probe_domain_pq_tls",
                  args: { domain: "openagents.com" }
                },
                {
                  id: "call-quote-1",
                  name: "deal_rules_evaluate",
                  args: { offerId: "pqc-hybrid-quick-win" }
                }
              ]
            }
          })
          yield* flushAsync

          // UI switches to Services tab with deterministic $5,000 USD quote receipt
          yield* play.expect(Locator.testId("sarah-quote-receipt")).toExist()
          yield* play.expect(Locator.text("Tier 2A: Hybrid PQ TLS & Edge Quick Win (Single Stack)")).toExist()

          // Switch back to Scorecard tab and confirm live PQ-OK X25519MLKEM768 receipt rendered
          yield* play.click(Locator.testId("sarah-tab-scorecard"))
          yield* play.expect(Locator.testId("sarah-tls-receipt-openagents.com")).toExist()
          yield* play.expect(Locator.text("PQ-OK · X25519MLKEM768")).toExist()

          // 5. Buyer locks in <= $10,000 USD Quick Win -> receives live Stripe USD payment link
          yield* play.click(Locator.testId("sarah-tab-services"))
          yield* play.type(Locator.testId("sarah-lead-name-input"), "Jordan Rivera")
          yield* play.type(Locator.testId("sarah-lead-email-input"), "jordan@fintech.example")
          yield* play.type(Locator.testId("sarah-lead-company-input"), "Rivera Pay")
          yield* play.click(Locator.testId("sarah-create-checkout-btn"))
          yield* flushAsync
          yield* play.expect(Locator.testId("sarah-payment-link-card")).toExist()
          yield* play.expect(Locator.text("Stripe USD Checkout Ready")).toExist()

          // 6. Selecting > $10,000 Tier 3 Full-Stack Migration switches CTA to Escalate to Founder (Chris)
          yield* play.click(Locator.testId("sarah-select-offer-pqc-full-migration"))
          yield* flushAsync
          yield* play.click(Locator.testId("sarah-escalate-founder-btn"))
          yield* flushAsync
          yield* play.expect(Locator.text("Escalated to Chris (Founder)")).toExist()
          assert.isTrue(notifications.some((n) => n.kind === "founder_escalation"))
        } finally {
          setSarahVoiceTestOverrides(null)
          globalThis.fetch = originalFetch
          yield* Effect.promise(() => dispose())
        }
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  )
})
