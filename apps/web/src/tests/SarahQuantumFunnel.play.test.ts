// @vitest-environment happy-dom
// Firm reason: 6 (Vitest HtmlPlay end-to-end UI flow test for SarahPage at /sarah: zero Sulafat leaks, AI Gateway voice + WAV persistence, in-page account creation, GitHub repo scan, and synced Web UI chat).
import os from "node:os"
import path from "node:path"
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

function visibleTextOfTestNode(node: TestHost.TestNode): string {
  if (node._tag === "Text") return node.text
  if (node._tag !== "Element") return ""
  if (node.tag === "svg" || node.tag === "style" || node.tag === "script") return ""
  if (node.attrs["data-words"] === "skip" || node.attrs["hidden"] !== undefined) return ""
  const cls = String(node.attrs["class"] ?? "")
  if (/\b(?:sr-only|oa-sr-only)\b/.test(cls)) return ""
  if (node.attrs["data-open"] === "false" && cls.includes("oa-hint")) return ""
  return node.children.map(visibleTextOfTestNode).join(" ")
}

function findTestElementByAttr(
  node: TestHost.TestNode,
  attr: string,
  value: string
): TestHost.TestElement | null {
  if (node._tag !== "Element") return null
  if (node.attrs[attr] === value) return node
  for (const child of node.children) {
    const found = findTestElementByAttr(child, attr, value)
    if (found) return found
  }
  return null
}

function countVisibleWordsInNode(node: TestHost.TestNode): number {
  const cleaned = visibleTextOfTestNode(node)
    .replace(/[·•—–→←↔|/\\()[\]{}"'`~*#]+/g, " ")
    .trim()
  if (!cleaned) return 0
  return cleaned.split(/\s+/).filter((t) => /[A-Za-z0-9$%]/.test(t)).length
}
import { Auth, signSessionToken } from "../server/Auth.ts"
import { SarahHostedBroker } from "../server/hosted/HostedSeams.ts"
import { SarahRoutes } from "../server/routes/sarahRoutes.ts"
import { SarahFunnelService } from "../server/SarahFunnelService.ts"
import { SarahArchiveAndSyncHelper } from "../server/SarahRepoAndArchive.ts"
import { SessionEventStore, type SessionEventStoreApi } from "../server/SessionEventStore.ts"

const PLAY_SESSION_SECRET = "test-sarah-play-oa-session-32b!!"

class MockAiGatewayRealtimeSocket implements VoiceWebSocketLike {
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
    if (parsed["type"] === "session-update") {
      queueMicrotask(() => {
        this.emit("message", { data: JSON.stringify({ type: "session-created" }) })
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

function makeSarahPlayWebHandler() {
  const notifications: Array<{ readonly kind: string; readonly email: string | null; readonly summary: string }> = []
  const storeBox: { current: SessionEventStoreApi | null } = { current: null }
  const archiveRoot = path.join(os.tmpdir(), `oa-sarah-play-${Date.now()}`)

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: "required",
      sessionSecret: PLAY_SESSION_SECRET,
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
          authToken: "vcst_play_ephemeral_secret",
          wsUrl: "wss://ai-gateway.vercel.sh/v4/ai/realtime-model?ai-model-id=google%2Fgemini-3.8-live",
          wsProtocols: ["ai-gateway-realtime.v1", "ai-gateway-auth.vcst_play_ephemeral_secret"],
          expiresAt: "2026-12-03T21:00:00Z",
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
        signingSecret: "test-sarah-play-signing-secret-32b!",
        archiveHelper,
        probeOpts: {
          lookupFn: async () => [{ address: "136.68.142.56", family: 4 }],
          rawHandshakeFn: async ({ servername }) =>
            servername === "legacy.example.com"
              ? { tlsVersion: "TLSv1.3", cipherSuite: "TLS_AES_256_GCM_SHA384", groupCode: 0x001d }
              : { tlsVersion: "TLSv1.3", cipherSuite: "TLS_AES_128_GCM_SHA256", groupCode: 0x11ec }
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

describe("SarahPage Interactive Voice, In-Page Account Creation & Synced Repo Chat UI (/sarah)", () => {
  it.effect(
    "drives SarahPage end-to-end: zero Sulafat leaks, AI Gateway voice + WAV persistence, in-page account creation, repo PQC scan, synced /chat thread, and USD checkout",
    () =>
      Effect.gen(function*() {
        const { handler, dispose, notifications, getEventStore } = makeSarahPlayWebHandler()
        const originalFetch = globalThis.fetch
        const socketBox: { current: MockAiGatewayRealtimeSocket | null } = { current: null }
        const cookieJar = new Map<string, string>()
        let signedInEmail: string | null = null

        const flushAsync = Effect.gen(function*() {
          yield* Effect.promise(
            () => new Promise<void>((resolve) => setTimeout(resolve, 25))
          )
          yield* TestHost.settle
        })

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const rawUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url
          if (rawUrl.startsWith("https://api.github.com/repos/acme/payments-api")) {
            if (rawUrl.includes("/git/trees/")) {
              return Response.json({
                tree: [{ path: "src/auth/jwt.ts", type: "blob", size: 320 }]
              })
            }
            if (rawUrl.includes("/contents/")) {
              return Response.json({
                content: Buffer.from(
                  `jwt.sign(payload, key, { algorithm: "RS256" }); // set-cookie`
                ).toString("base64")
              })
            }
            return Response.json({ default_branch: "main", private: false, language: "TypeScript" })
          }

          const fullUrl = new URL(rawUrl, "https://openagents.com")
          if (fullUrl.pathname === "/api/auth/me") {
            return Response.json({
              checked: true,
              authenticated: Boolean(signedInEmail),
              signedIn: Boolean(signedInEmail),
              workosEnabled: true,
              label: signedInEmail ?? "",
              email: signedInEmail,
              githubConnected: false,
              githubLogin: null
            })
          }
          if (fullUrl.pathname === "/api/auth/workos/magic/start") {
            return Response.json({ ok: true, state: "sent", pending: "pend_tok_1" })
          }
          if (fullUrl.pathname === "/api/auth/workos/magic/verify") {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as { email?: string; code?: string }
            if (parsed.code === "654321" && parsed.email) {
              signedInEmail = parsed.email
              const jwt = signSessionToken(
                {
                  accountId: "acct_sarah_web_user",
                  kind: "person",
                  label: parsed.email,
                  email: parsed.email,
                  sessionId: "sid_play_1"
                },
                PLAY_SESSION_SECRET
              )
              cookieJar.set("oa_session", jwt)
              return Response.json({ ok: true })
            }
            return Response.json({ ok: false, error: "Invalid code" }, { status: 400 })
          }

          const headers = new Headers(init?.headers)
          const signedInJwt = cookieJar.get("oa_session")
          if (signedInJwt) {
            headers.set("Authorization", `Bearer ${signedInJwt}`)
          }
          const res = await handler(
            new Request(fullUrl.toString(), {
              method: init?.method ?? "GET",
              headers,
              ...(init?.body !== undefined ? { body: init.body } : {})
            })
          )
          const setCookie = res.headers.get("set-cookie")
          if (setCookie) {
            const pair = setCookie.split(";")[0] ?? ""
            const eq = pair.indexOf("=")
            if (eq > 0) {
              cookieJar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim())
            }
          }
          return res
        }) as typeof fetch

        setSarahVoiceTestOverrides({
          enableMic: false,
          createWebSocket: () => {
            const ws = new MockAiGatewayRealtimeSocket()
            socketBox.current = ws
            queueMicrotask(() => ws.open())
            return ws
          }
        })

        try {
          const play = yield* HtmlPlay.make(SarahPage, {})
          yield* flushAsync

          // 1. Disclosed AI badge & architectural telemetry strip visible; ZERO "Sulafat" anywhere in DOM
          // At rest the page is the orb alone. The workspace opens on request.
          yield* play.expect(Locator.testId("sarah-voice-orb")).toExist()
          yield* play.expect(Locator.testId("sarah-telemetry-strip")).toBeAbsent()
          yield* play.click(Locator.testId("sarah-open-workbench"))
          yield* flushAsync
          yield* play.expect(Locator.testId("sarah-ai-disclosure-badge")).toExist()
          yield* play.expect(Locator.testId("sarah-telemetry-strip")).toExist()
          yield* play.expect(Locator.testId("sarah-employee-card")).toExist()
          const fullVisibleText = visibleTextOfTestNode(play.root.container)
          assert.notInclude(fullVisibleText, "Sulafat")
          assert.notInclude(fullVisibleText, "Leda")
          const inspectorEl = findTestElementByAttr(
            play.root.container,
            "aria-label",
            "Quantum Exposure Scorecard"
          )
          assert.isNotNull(inspectorEl)
          assert.isAbove(countVisibleWordsInNode(inspectorEl), 5)
          assert.isAtMost(
            countVisibleWordsInNode(inspectorEl),
            35,
            "Quantum inspector must stay within Darklit <= 35-word ceiling"
          )
          assert.isAtMost(
            countVisibleWordsInNode(play.root.container),
            55,
            "Full Quantum workbench at rest must stay calm and compact"
          )
          assert.notMatch(
            fullVisibleText,
            /[A-Z]{4,}\s+(?:[·/|&-]\s+)?[A-Z]{4,}/,
            "Zero multi-word ALL-CAPS headers on /quantum"
          )

          // 2. Casual text turn updates exposure scorecard + persisted TXT counter
          yield* play.type(
            Locator.testId("sarah-voice-prompt-input"),
            "We run fintech Go APIs behind AWS ALB with classical TLS, Postgres VARCHAR keys, and RS256 JWT cookies for 7 years."
          )
          yield* play.click(Locator.testId("sarah-voice-prompt-send"))
          yield* flushAsync
          yield* play.expect(Locator.text("High urgency")).toExist()
          yield* play.expect(Locator.testId("sarah-triggered-traps")).toExist()

          // 3. Connect Live Voice via Vercel AI Gateway -> zero "Sulafat" in live heading + WAV turn persisted
          yield* play.click(Locator.testId("sarah-voice-connect-btn"))
          yield* flushAsync
          // The orb carries the state. Its words reach screen readers only.
          yield* play.expect(Locator.text("Listening")).toExist()
          assert.notInclude(document.body.textContent ?? "", "Sulafat")
          assert.isNotNull(socketBox.current)

          // Simulate AI Gateway audio + transcript turn completion -> persists RIFF WAV recording
          const samplePcm = Buffer.from(new Int16Array([300, -300, 500, -500]).buffer).toString("base64")
          socketBox.current.receive({
            type: "input-transcription-completed",
            transcript: "Can we attach our payments-api repo?"
          })
          socketBox.current.receive({ type: "audio-delta", delta: samplePcm })
          socketBox.current.receive({
            type: "audio-transcript-delta",
            delta: "Yes — let's create your OpenAgents account right here and scan it."
          })
          socketBox.current.receive({
            type: "function-call-arguments-done",
            callId: "call-repo-1",
            name: "open_repo_audit_flow",
            arguments: JSON.stringify({
              repoSlug: "acme/payments-api",
              focusNotes: "Check RS256 cookies"
            })
          })
          socketBox.current.receive({ type: "response-done" })
          yield* flushAsync
          yield* flushAsync

          // 4. open_repo_audit_flow switched right pane to Step 01 In-Page Account Creation Gate on /sarah
          yield* play.expect(Locator.testId("sarah-inline-auth-gate")).toExist()
          yield* play.type(Locator.testId("sarah-auth-email-input"), "cto@acme.example")
          yield* play.click(Locator.testId("sarah-auth-send-code-btn"))
          yield* flushAsync
          yield* play.type(Locator.testId("sarah-auth-code-input"), "654321")
          yield* play.click(Locator.testId("sarah-auth-verify-code-btn"))
          yield* flushAsync

          // 5. Account verified in-place without leaving /sarah -> attach repo & run PQC scan
          yield* play.expect(Locator.testId("sarah-repo-connect-card")).toExist()
          yield* play.click(Locator.testId("sarah-run-repo-audit-btn"))
          yield* flushAsync

          yield* play.expect(Locator.testId("sarah-repo-findings-card")).toExist()
          yield* play.expect(Locator.testId("sarah-open-webui-chat-link")).toExist()
          yield* play.expect(Locator.testId("sarah-synced-chat-card")).toExist()

          // Send follow-up workspace chat message synced to SessionEventStore (/chat/:id)
          yield* play.type(
            Locator.testId("sarah-workspace-chat-input"),
            "Open a remediation plan for src/auth/jwt.ts"
          )
          yield* play.click(Locator.testId("sarah-workspace-chat-send-btn"))
          yield* flushAsync

          const syncedConversations = yield* getEventStore().listConversations(
            "acct_sarah_web_user"
          )
          assert.strictEqual(syncedConversations.length, 1)
          assert.include(syncedConversations[0]!.title, "acme/payments-api")

          // 6. Buyer locks in <= $10,000 USD package -> receives Stripe USD checkout link, and >$10k escalates
          yield* play.click(Locator.testId("sarah-tab-services"))
          yield* play.type(Locator.testId("sarah-lead-name-input"), "Jordan Rivera")
          yield* play.type(Locator.testId("sarah-lead-company-input"), "Acme Pay")
          yield* play.click(Locator.testId("sarah-create-checkout-btn"))
          yield* flushAsync
          yield* play.expect(Locator.testId("sarah-payment-link-card")).toExist()

          yield* play.click(Locator.testId("sarah-select-offer-pqc-full-migration"))
          yield* flushAsync
          yield* play.click(Locator.testId("sarah-escalate-founder-btn"))
          yield* flushAsync
          yield* play.expect(Locator.text("Escalated to Chris")).toExist()
          assert.isTrue(notifications.some((n) => n.kind === "founder_escalation"))
        } finally {
          setSarahVoiceTestOverrides(null)
          globalThis.fetch = originalFetch
          yield* Effect.promise(() => dispose())
        }
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  )
})
