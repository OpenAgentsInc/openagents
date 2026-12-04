// Firm reason: 6 (Vitest server, SSRF, TLS 1.3 handshake, text + RIFF WAV audio archiving, account gate, and SessionEventStore repo-sync tests for /api/public/sarah/*).
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { encodePcm16Base64, encodePcm16ChunksToWavBase64 } from "@openagentsinc/voice"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { SarahHostedBroker } from "../server/hosted/HostedSeams.ts"
import { SarahRoutes } from "../server/routes/sarahRoutes.ts"
import {
  SarahFunnelService,
  isPublicUnicastIp,
  normalizeAndValidateProbeDomain,
  probePublicDomainPqTls
} from "../server/SarahFunnelService.ts"
import {
  SarahArchiveAndSyncHelper,
  buildSarahProspectAccountId,
  isValidRiffWav,
  scanGitHubRepositoryForPqc
} from "../server/SarahRepoAndArchive.ts"
import { SessionEventStore, type SessionEventStoreApi } from "../server/SessionEventStore.ts"

const TEST_SESSION_SECRET = "test-sarah-oa-session-secret-32b!!"

function makeSarahTestWebHandler() {
  const notifications: Array<{ readonly kind: string; readonly email: string | null; readonly summary: string }> = []
  const storeBox: { current: SessionEventStoreApi | null } = { current: null }
  const archiveRoot = path.join(os.tmpdir(), `oa-sarah-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: TEST_SESSION_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_local_dev"
    })
  )
  const storeLayer = SessionEventStore.layerMemory

  const testBrokerLayer = Layer.succeed(
    SarahHostedBroker,
    SarahHostedBroker.of({
      mode: "hosted",
      isVoiceConfigured: () => true,
      mintVoiceToken: ({ voiceName }) =>
        Effect.succeed({
          ok: true as const,
          transport: "ai_gateway" as const,
          authToken: "vcst_test_ephemeral_secret",
          wsUrl: "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=google%2Fgemini-3.8-live",
          wsProtocols: ["ai-gateway-realtime.v1", "ai-gateway-auth.vcst_test_ephemeral_secret"],
          expiresAt: "2026-12-03T21:05:00Z",
          model: "google/gemini-3.8-live",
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
      const eventStore = yield* SessionEventStore
      storeBox.current = eventStore
      const archiveHelper = new SarahArchiveAndSyncHelper({
        archiveRoot,
        eventStore
      })
      return SarahFunnelService.make(broker, {
        signingSecret: "test-sarah-signing-secret-32bytes!",
        archiveHelper,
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
  ).pipe(Layer.provide(Layer.mergeAll(testBrokerLayer, storeLayer)))

  const appLayer = SarahRoutes.pipe(
    Layer.provide(
      Layer.mergeAll(authLayer, storeLayer, testBrokerLayer, funnelLayer, HttpServer.layerServices)
    )
  )

  return {
    ...HttpRouter.toWebHandler(appLayer),
    notifications,
    getEventStore: () => storeBox.current!
  }
}

describe("Sarah Quantum Risk Assessment Server Routes, Audio/Text Archive & Repo Sync (/api/public/sarah/*)", () => {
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

  it("persists both structured text transcripts and playable RIFF WAV audio turns via AI Gateway grant", async () => {
    const { handler, dispose, getEventStore } = makeSarahTestWebHandler()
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

      const mintRes = await handler(
        new Request("https://openagents.com/api/public/sarah/voice-token", {
          method: "POST",
          headers: {
            Origin: "https://openagents.com",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ voiceName: "Sulafat" })
        })
      )
      assert.strictEqual(mintRes.status, 200)
      const cookiePairA = (mintRes.headers.get("set-cookie") ?? "").split(";")[0] ?? ""
      const mintBody = (await mintRes.json()) as {
        readonly ok: boolean
        readonly transport: string
        readonly authToken: string
        readonly wsProtocols: ReadonlyArray<string>
        readonly snapshot: { readonly sessionToken: string }
      }
      assert.strictEqual(mintBody.transport, "ai_gateway")
      assert.strictEqual(mintBody.authToken, "vcst_test_ephemeral_secret")
      assert.include(mintBody.wsProtocols, "ai-gateway-realtime.v1")

      // Record a completed voice turn with both 16kHz user WAV and 24kHz assistant WAV
      const userWav = encodePcm16ChunksToWavBase64(
        [encodePcm16Base64(new Int16Array([200, -200, 450, -450]))],
        16_000
      )!
      const assistantWav = encodePcm16ChunksToWavBase64(
        [encodePcm16Base64(new Int16Array([320, -320, 640, -640, 120, -120]))],
        24_000
      )!
      const voiceTurnRes = await handler(
        new Request("https://openagents.com/api/public/sarah/voice-turn", {
          method: "POST",
          headers: {
            Origin: "https://openagents.com",
            Cookie: cookiePairA,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            userText:
              "We run HIPAA healthcare services on AWS ALB with classical TLS and RS256 JWT cookies for 10 years.",
            assistantText: "Classical RSA isn't broken tonight, though 10-year HIPAA traffic needs hybrid X25519MLKEM768.",
            userAudioWavBase64: userWav.wavBase64,
            userAudioSampleRateHz: 16_000,
            userAudioDurationMs: 1250,
            assistantAudioWavBase64: assistantWav.wavBase64,
            assistantAudioSampleRateHz: 24_000,
            assistantAudioDurationMs: 2100
          })
        })
      )
      assert.strictEqual(voiceTurnRes.status, 200)
      const voiceTurnBody = (await voiceTurnRes.json()) as {
        readonly ok: boolean
        readonly savedAudio: ReadonlyArray<{ readonly audioId: string; readonly role: string; readonly audioUrl: string }>
        readonly snapshot: {
          readonly sessionToken: string
          readonly textTurnCount: number
          readonly audioRecordingCount: number
          readonly scorecard: { readonly overallTier: string }
        }
      }
      assert.isTrue(voiceTurnBody.ok)
      assert.strictEqual(voiceTurnBody.savedAudio.length, 2)
      assert.strictEqual(voiceTurnBody.snapshot.textTurnCount, 2)
      assert.strictEqual(voiceTurnBody.snapshot.audioRecordingCount, 2)
      assert.strictEqual(voiceTurnBody.snapshot.scorecard.overallTier, "high_hndl")

      // Fetch archive manifest + stream back raw RIFF WAV bytes
      const recListRes = await handler(
        new Request(
          `https://openagents.com/api/public/sarah/recordings/${encodeURIComponent(voiceTurnBody.snapshot.sessionToken)}`
        )
      )
      assert.strictEqual(recListRes.status, 200)
      const recList = (await recListRes.json()) as {
        readonly textTurnCount: number
        readonly audioRecordingCount: number
      }
      assert.strictEqual(recList.textTurnCount, 2)
      assert.strictEqual(recList.audioRecordingCount, 2)

      const wavStreamRes = await handler(
        new Request(`https://openagents.com${voiceTurnBody.savedAudio[0]!.audioUrl}`)
      )
      assert.strictEqual(wavStreamRes.status, 200)
      assert.strictEqual(wavStreamRes.headers.get("content-type"), "audio/wav")
      const wavBytes = new Uint8Array(await wavStreamRes.arrayBuffer())
      assert.isTrue(isValidRiffWav(wavBytes))

      // Verify prospect events were also written to SessionEventStore under RequireAccount-compliant acct_sarah_* tenant
      const prospectRef = voiceTurnBody.snapshot.sessionToken.split(".")[1]!
      const prospectTenant = buildSarahProspectAccountId(prospectRef)
      assert.isTrue(prospectTenant.startsWith("acct_"))
      const storedProspectEvents = await Effect.runPromise(
        getEventStore().listEvents(prospectTenant, prospectRef, 0, 50)
      )
      assert.isTrue(storedProspectEvents.some((e) => e.kind === "user_message"))
      assert.isTrue(storedProspectEvents.some((e) => e.kind === "text_delta"))
      assert.isTrue(
        storedProspectEvents.some(
          (e) => e.kind === "tool_call" && e.toolName === "sarah_audio_recording"
        )
      )
    } finally {
      await dispose()
    }
  })

  it("enforces account sign-in before repo attachment, scans crypto/schema files, and syncs to SessionEventStore (/chat/:id)", async () => {
    const scanned = await scanGitHubRepositoryForPqc({
      repoSlug: "acme/payments-api",
      branch: "main",
      focusNotes: "Check auth/jwt.ts cookies and db/schema.sql",
      fetchImpl: (async (input: RequestInfo | URL) => {
        const u = String(input)
        if (u.endsWith("/repos/acme/payments-api")) {
          return Response.json({ default_branch: "main", private: false, language: "TypeScript" })
        }
        if (u.includes("/git/trees/main")) {
          return Response.json({
            tree: [
              { path: "package.json", type: "blob", size: 220 },
              { path: "src/auth/jwt.ts", type: "blob", size: 420 },
              { path: "db/schema.sql", type: "blob", size: 310 }
            ]
          })
        }
        if (u.includes("/contents/src/auth/jwt.ts")) {
          return Response.json({
            content: Buffer.from(
              `import jwt from "jsonwebtoken"\nexport const signSession = (p: object) => jwt.sign(p, key, { algorithm: "RS256" })\n// set-cookie session\n`
            ).toString("base64")
          })
        }
        if (u.includes("/contents/db/schema.sql")) {
          return Response.json({
            content: Buffer.from(`CREATE TABLE api_keys (id INT, pubkey VARCHAR(64));\n`).toString(
              "base64"
            )
          })
        }
        return Response.json({ content: Buffer.from(`{"name":"payments-api"}`).toString("base64") })
      }) as typeof fetch
    })
    assert.isTrue(scanned.ok)
    if (scanned.ok) {
      assert.isTrue(scanned.receipt.findings.some((f) => f.file === "src/auth/jwt.ts"))
      assert.isTrue(scanned.receipt.findings.some((f) => f.file === "db/schema.sql"))
    }

    const { handler, dispose, getEventStore } = makeSarahTestWebHandler()
    const origFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input)
      if (u.startsWith("https://api.github.com/repos/acme/payments-api")) {
        if (u.includes("/git/trees/")) {
          return Response.json({
            tree: [{ path: "src/auth/jwt.ts", type: "blob", size: 300 }]
          })
        }
        if (u.includes("/contents/")) {
          return Response.json({
            content: Buffer.from(`jwt.sign(payload, key, { algorithm: "RS256" }); // cookie`).toString(
              "base64"
            )
          })
        }
        return Response.json({ default_branch: "main", private: false, language: "TypeScript" })
      }
      return origFetch(input, init)
    }) as typeof fetch

    try {
      // 1. Unauthenticated repo-analyze MUST return 401
      const unauthRes = await handler(
        new Request("https://openagents.com/api/public/sarah/repo-analyze", {
          method: "POST",
          headers: {
            Origin: "https://openagents.com",
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ repoSlug: "acme/payments-api" })
        })
      )
      assert.strictEqual(unauthRes.status, 401)

      // 2. Signed-in OpenAgents account attaches repo -> synced to SessionEventStore (/chat/:id)
      const sessionJwt = signSessionToken(
        {
          accountId: "acct_buyer_42",
          kind: "person",
          label: "Buyer 42",
          email: "buyer42@acme.example",
          sessionId: "sid_test_42"
        },
        TEST_SESSION_SECRET
      )
      const authCookie = `oa_session=${sessionJwt}`

      const analyzeRes = await handler(
        new Request("https://openagents.com/api/public/sarah/repo-analyze", {
          method: "POST",
          headers: {
            Origin: "https://openagents.com",
            Cookie: authCookie,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            repoSlug: "acme/payments-api",
            branch: "main",
            focusNotes: "Check cookie JWT sizing"
          })
        })
      )
      assert.strictEqual(analyzeRes.status, 200)
      const sarahCookie = (analyzeRes.headers.get("set-cookie") ?? "").split(";")[0] ?? ""
      const analyzeBody = (await analyzeRes.json()) as {
        readonly ok: boolean
        readonly conversationId: string
        readonly chatPath: string
        readonly receipt: { readonly repoSlug: string; readonly findings: ReadonlyArray<{ readonly file: string }> }
      }
      assert.isTrue(analyzeBody.ok)
      assert.strictEqual(analyzeBody.chatPath, `/chat/${analyzeBody.conversationId}`)
      assert.strictEqual(analyzeBody.receipt.repoSlug, "acme/payments-api")

      // 3. Follow-up workspace chat message appends to the exact same SessionEventStore conversation
      const chatRes = await handler(
        new Request("https://openagents.com/api/public/sarah/repo-chat", {
          method: "POST",
          headers: {
            Origin: "https://openagents.com",
            Cookie: `${authCookie}; ${sarahCookie}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            message: "How should we refactor src/auth/jwt.ts so cookies stay below 4 KB?"
          })
        })
      )
      assert.strictEqual(chatRes.status, 200)
      const chatBody = (await chatRes.json()) as {
        readonly ok: boolean
        readonly conversationId: string
        readonly workspaceMessages: ReadonlyArray<{ readonly role: string; readonly text: string }>
      }
      assert.strictEqual(chatBody.conversationId, analyzeBody.conversationId)

      const accountConversations = await Effect.runPromise(
        getEventStore().listConversations("acct_buyer_42")
      )
      assert.isTrue(accountConversations.some((c) => c.id === analyzeBody.conversationId))
    } finally {
      globalThis.fetch = origFetch
      await dispose()
    }
  })
})
