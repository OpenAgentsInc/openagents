// Firm reason: 6 (Vitest server, SSRF, TLS 1.3 handshake, and session-isolation tests for /api/public/sarah/*).
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { SarahHostedBroker } from "../server/hosted/HostedSeams.ts"
import { SarahRoutes } from "../server/routes/sarahRoutes.ts"
import {
  SARAH_PROSPECT_COOKIE_NAME,
  SarahFunnelService,
  isPublicUnicastIp,
  normalizeAndValidateProbeDomain,
  probePublicDomainPqTls
} from "../server/SarahFunnelService.ts"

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
        signingSecret: "test-sarah-signing-secret-32bytes!",
        probeOpts: {
          lookupFn: async (hostname) => {
            if (hostname === "metadata.internal.example.com") {
              return [{ address: "169.254.169.254", family: 4 }]
            }
            return [{ address: "136.68.142.56", family: 4 }]
          },
          rawHandshakeFn: async ({ servername }) => {
            if (servername === "legacy.example.com") {
              return {
                tlsVersion: "TLSv1.3",
                cipherSuite: "TLS_AES_256_GCM_SHA384",
                groupCode: 0x001d
              }
            }
            return {
              tlsVersion: "TLSv1.3",
              cipherSuite: "TLS_AES_128_GCM_SHA256",
              groupCode: 0x11ec
            }
          }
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

describe("Sarah Quantum Risk Assessment Server Routes & TLS Probe (/api/public/sarah/*)", () => {
  it("enforces SSRF IP/domain guards and detects X25519MLKEM768 vs classical TLS 1.3 groups", async () => {
    assert.isFalse(isPublicUnicastIp("127.0.0.1"))
    assert.isFalse(isPublicUnicastIp("10.0.0.42"))
    assert.isFalse(isPublicUnicastIp("169.254.169.254"))
    assert.isFalse(isPublicUnicastIp("172.16.12.1"))
    assert.isFalse(isPublicUnicastIp("192.168.1.1"))
    assert.isFalse(isPublicUnicastIp("100.64.1.1"))
    assert.isFalse(isPublicUnicastIp("::1"))
    assert.isFalse(isPublicUnicastIp("::ffff:127.0.0.1"))
    assert.isFalse(isPublicUnicastIp("fc00::1"))
    assert.isFalse(isPublicUnicastIp("fe80::1"))
    assert.isTrue(isPublicUnicastIp("1.1.1.1"))
    assert.isTrue(isPublicUnicastIp("136.68.142.56"))
    assert.isTrue(isPublicUnicastIp("2606:4700:4700::1111"))

    assert.isFalse(normalizeAndValidateProbeDomain("http://127.0.0.1").ok)
    assert.isFalse(normalizeAndValidateProbeDomain("localhost").ok)
    assert.isFalse(normalizeAndValidateProbeDomain("https://openagents.com:8443").ok)
    const valid = normalizeAndValidateProbeDomain("https://OpenAgents.com/sarah")
    assert.isTrue(valid.ok)
    if (valid.ok) assert.strictEqual(valid.domain, "openagents.com")

    const ssrfBlocked = await probePublicDomainPqTls("evil-rebind.example.com", {
      lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
      rawHandshakeFn: async () => {
        throw new Error("should never connect to metadata IP")
      }
    })
    assert.isFalse(ssrfBlocked.reachable)
    assert.strictEqual(ssrfBlocked.error, "Blocked non-public IP address")

    const pqOk = await probePublicDomainPqTls("openagents.com", {
      lookupFn: async () => [{ address: "136.68.142.56", family: 4 }],
      rawHandshakeFn: async () => ({
        tlsVersion: "TLSv1.3",
        cipherSuite: "TLS_AES_128_GCM_SHA256",
        groupCode: 0x11ec
      })
    })
    assert.isTrue(pqOk.reachable)
    assert.isTrue(pqOk.pqReady)
    assert.strictEqual(pqOk.negotiatedGroup, "X25519MLKEM768")
  })

  it("isolates prospect sessions via signed cookies, refuses cross-origin token minting, and serves downloadable briefs", async () => {
    const { handler, dispose } = makeSarahTestWebHandler()
    try {
      const crossOriginRes = await handler(
        new Request("https://openagents.com/api/public/sarah/voice-token", {
          method: "POST",
          headers: {
            Origin: "https://attacker.example",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ voiceName: "Sulafat" })
        })
      )
      assert.strictEqual(crossOriginRes.status, 403)

      const crossSiteFetchRes = await handler(
        new Request("https://openagents.com/api/public/sarah/voice-token", {
          method: "POST",
          headers: {
            "Sec-Fetch-Site": "cross-site",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ voiceName: "Sulafat" })
        })
      )
      assert.strictEqual(crossSiteFetchRes.status, 403)

      // Session A updates healthcare stack with classical TLS -> scores high_hndl
      const turnARes = await handler(
        new Request("https://openagents.com/api/public/sarah/turn", {
          method: "POST",
          headers: {
            Origin: "https://openagents.com",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            message:
              "We are a HIPAA healthcare SaaS on AWS ALB with classical TLS, RS256 JWT cookies, and 10 years retention."
          })
        })
      )
      assert.strictEqual(turnARes.status, 200)
      const setCookieA = turnARes.headers.get("set-cookie") ?? ""
      assert.include(setCookieA, `${SARAH_PROSPECT_COOKIE_NAME}=`)
      const cookiePairA = setCookieA.split(";")[0] ?? ""
      const bodyA = (await turnARes.json()) as {
        readonly ok: boolean
        readonly reply: string
        readonly snapshot: { readonly sessionToken: string; readonly scorecard: { readonly overallTier: string } }
      }
      assert.isTrue(bodyA.ok)
      assert.include(bodyA.reply, "Sarah")
      assert.strictEqual(bodyA.snapshot.scorecard.overallTier, "high_hndl")

      // Session A cookie resumes Session A without needing body sessionToken
      const resumeARes = await handler(
        new Request("https://openagents.com/api/public/sarah/session", {
          method: "POST",
          headers: {
            Cookie: cookiePairA,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({})
        })
      )
      const resumeABody = (await resumeARes.json()) as {
        readonly snapshot: { readonly sessionToken: string; readonly scorecard: { readonly overallTier: string } }
      }
      assert.strictEqual(resumeABody.snapshot.sessionToken, bodyA.snapshot.sessionToken)
      assert.strictEqual(resumeABody.snapshot.scorecard.overallTier, "high_hndl")

      // Session B starts fresh with no cookie -> completely isolated from Session A
      const initBRes = await handler(
        new Request("https://openagents.com/api/public/sarah/session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({})
        })
      )
      const bodyB = (await initBRes.json()) as {
        readonly snapshot: { readonly sessionToken: string; readonly scorecard: { readonly overallTier: string } }
      }
      assert.notStrictEqual(bodyB.snapshot.sessionToken, bodyA.snapshot.sessionToken)
      assert.strictEqual(bodyB.snapshot.scorecard.overallTier, "insufficient_info")

      // Tampered brief token -> 404
      const forgedBrief = await handler(
        new Request("https://openagents.com/api/public/sarah/brief/sp1.00000000-0000-0000-0000-000000000000.forged")
      )
      assert.strictEqual(forgedBrief.status, 404)

      // Valid signed brief token -> 200 Markdown
      const briefARes = await handler(
        new Request(
          `https://openagents.com/api/public/sarah/brief/${encodeURIComponent(bodyA.snapshot.sessionToken)}`
        )
      )
      assert.strictEqual(briefARes.status, 200)
      const briefMd = await briefARes.text()
      assert.include(briefMd, "HIGH_HNDL")
      assert.include(briefMd, "Healthcare")
    } finally {
      await dispose()
    }
  })
})
