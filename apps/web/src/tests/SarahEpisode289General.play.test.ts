// @vitest-environment happy-dom
// Vitest HtmlPlay UI flow test for SarahEp289Page (/sarah) and Quantum separation (/quantum).
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { SarahEp289Page } from "../client/pages/SarahEp289Page.ts"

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

function countVisibleWordsInNode(node: TestHost.TestNode): number {
  const cleaned = visibleTextOfTestNode(node)
    .replace(/[·•—–→←↔|/\\()[\]{}"'`~*#]+/g, " ")
    .trim()
  if (!cleaned) return 0
  return cleaned.split(/\s+/).filter((t) => /[A-Za-z0-9$%]/.test(t)).length
}
import { SarahPage } from "../client/pages/SarahPage.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { SarahHostedBroker } from "../server/hosted/HostedSeams.ts"
import { OpenAgentsCloudRouter } from "../server/OpenAgentsCloudRouter.ts"
import { SarahEp289Routes } from "../server/routes/sarahEp289Routes.ts"
import { SarahEp289Service } from "../server/SarahEp289Service.ts"
import { SarahArchiveAndSyncHelper } from "../server/SarahRepoAndArchive.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { TestTimeCapabilityService } from "../server/TestTimeCapabilityService.ts"

function makeSarahEp289PlayWebHandler() {
  const archiveRoot = path.join(os.tmpdir(), `oa-sarah-ep289-play-${process.pid}`)
  const brokerLayer = Layer.succeed(
    SarahHostedBroker,
    SarahHostedBroker.of({
      mode: "hosted",
      isVoiceConfigured: () => true,
      mintVoiceToken: ({ voiceName }) =>
        Effect.succeed({
          ok: true as const,
          transport: "gemini_direct" as const,
          authToken: "ephem_play_token",
          expiresAt: "2026-12-10T00:00:00.000Z",
          model: "gemini-4-live",
          voiceName,
          mode: "live" as const
        }),
      createPaymentLink: () =>
        Effect.succeed({ ok: false as const, error: "Unused" }),
      sendLeadOrBriefNotification: () =>
        Effect.succeed({ emailedVisitor: false, notifiedFounder: false, mode: "dry_run" as const })
    })
  )
  const capLayer = TestTimeCapabilityService.layer.pipe(
    Layer.provideMerge(CapabilityGrantService.layerFromEnv)
  )
  const routerLayer = OpenAgentsCloudRouter.layerFromEnv.pipe(Layer.provideMerge(capLayer))
  const serviceLayer = Layer.effect(
    SarahEp289Service,
    Effect.gen(function* () {
      const broker = yield* SarahHostedBroker
      const cloudRouter = yield* OpenAgentsCloudRouter
      const capabilityService = yield* TestTimeCapabilityService
      const store = yield* SessionEventStore
      return SarahEp289Service.make({
        broker,
        cloudRouter,
        capabilityService,
        archiveHelper: new SarahArchiveAndSyncHelper({
          archiveRoot,
          eventStore: store
        }),
        signingSecret: "play-sarah-ep289-cookie-secret-32b!!"
      })
    })
  ).pipe(
    Layer.provide(
      Layer.mergeAll(brokerLayer, routerLayer, capLayer, SessionEventStore.layerMemory)
    )
  )

  const appLayer = SarahEp289Routes.pipe(
    Layer.provide(Layer.mergeAll(serviceLayer, brokerLayer, HttpServer.layerServices))
  )
  return HttpRouter.toWebHandler(appLayer)
}

describe("SarahEp289Page (/sarah) & QuantumPage (/quantum) HtmlPlay E2E", () => {
  it.effect("renders /sarah as a single chat transcript + voice controls with zero side panels or decorations", () =>
    Effect.gen(function* () {
      const { handler, dispose } = makeSarahEp289PlayWebHandler()
      const origFetch = globalThis.fetch
      let cookieJar = ""
      globalThis.fetch = async (input, init) => {
        const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        const resolvedUrl = urlStr.startsWith("http")
          ? urlStr
          : `https://openagents.com${urlStr.startsWith("/") ? "" : "/"}${urlStr}`
        if (resolvedUrl.includes("/api/auth/status")) {
          throw new Error("Deprecated /api/auth/status called; must call /api/auth/me")
        }
        if (resolvedUrl.includes("/api/auth/me")) {
          return new Response(
            JSON.stringify({
              authenticated: false,
              signedIn: false,
              workosEnabled: true,
              principal: null,
              github: { connected: false, login: null }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        const headers = new Headers(init?.headers ?? {})
        headers.set("origin", "https://openagents.com")
        if (cookieJar) headers.set("cookie", cookieJar)
        const res = await handler(
          new Request(resolvedUrl, {
            method: init?.method ?? "GET",
            headers,
            ...(init?.body ? { body: init.body } : {})
          })
        )
        const sc = res.headers.get("set-cookie")
        if (sc) cookieJar = sc.split(";")[0]!
        return res
      }

      try {
        const play = yield* HtmlPlay.make(SarahEp289Page, {})

        const flushAsync = Effect.gen(function* () {
          yield* Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 25)))
          yield* TestHost.settle
        })

        // 1. Minimal surface: single chat transcript + Talk button + text input, zero side panels or decorations
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-ep289-page")).toExist()
        yield* play.expect(Locator.testId("sarah-transcript")).toExist()
        yield* play.expect(Locator.testId("sarah-connect-btn")).toExist()
        yield* play.expect(Locator.testId("sarah-prompt-input")).toExist()
        yield* play.expect(Locator.testId("sarah-prompt-send")).toExist()
        yield* play.expect(Locator.testId("sarah-drawer")).toBeAbsent()
        yield* play.expect(Locator.testId("sarah-voice-orb")).toBeAbsent()
        yield* play.expect(Locator.testId("sarah-ep289-router-deck")).toBeAbsent()
        yield* play.expect(Locator.testId("sarah-ep289-plugin-deck")).toBeAbsent()
        yield* play.expect(Locator.testId("sarah-header-quantum-link")).toBeAbsent()
        yield* play.expect(Locator.text("Sulafat")).toBeAbsent()
        assert.isAtMost(
          countVisibleWordsInNode(play.root.container),
          5,
          "/sarah at rest must render only Talk + Send controls with zero clutter"
        )
        assert.notMatch(
          visibleTextOfTestNode(play.root.container),
          /[A-Z]{4,}\s+(?:[·/|&-]\s+)?[A-Z]{4,}/,
          "Zero multi-word ALL-CAPS headers on /sarah"
        )

        // 2. Send a text message and confirm both user + Sarah turns render cleanly in the transcript
        yield* play.type(Locator.testId("sarah-prompt-input"), "Hello Sarah")
        yield* play.click(Locator.testId("sarah-prompt-send"))
        yield* flushAsync
        yield* play.expect(Locator.text("Hello Sarah")).toExist()
        yield* play.expect(Locator.text("Sarah")).toExist()

        // 3. When Sarah opens workspace code, the streamlined right drawer appears and can be closed cleanly
        const { sarahEp289Controller } = yield* Effect.promise(
          () => import("../client/pages/SarahEp289Page.ts")
        )
        yield* Effect.promise(() =>
          sarahEp289Controller.openCodeFile(
            "OpenAgentsInc/openagents",
            "apps/web/src/client/pages/SarahEp289Page.ts",
            "sarah"
          )
        )
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-drawer")).toExist()
        yield* play.expect(Locator.testId("sarah-drawer-file-list")).toExist()
        yield* play.click(Locator.testId("sarah-drawer-close-btn"))
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-drawer")).toBeAbsent()

        // 4. Verify QuantumPage (SarahPage) still mounts cleanly via HtmlPlay
        const quantumPlay = yield* HtmlPlay.make(SarahPage, {})
        yield* flushAsync
        yield* quantumPlay.expect(Locator.testId("sarah-voice-orb")).toExist()
      } finally {
        globalThis.fetch = origFetch
        yield* Effect.promise(() => dispose())
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  )

  it.effect(
    "handles plain-text 413 Request Entity Too Large safely, parses nested /api/auth/me, and splits oversized voice-turn uploads",
    () =>
      Effect.gen(function* () {
        const {
          parseAuthMeSummary,
          readSarahApiJson,
          uploadBoundedSarahVoiceTurn
        } = yield* Effect.promise(() => import("../client/pages/sarahApiHelpers.ts"))
        const { encodePcm16SamplesToWavBytes, encodeUint8ToBase64 } = yield* Effect.promise(
          () => import("@openagentsinc/voice")
        )

        // 1. Plain-text Vercel 413 response never throws Unexpected token 'R'
        const plain413 = new Response("Request Entity Too Large", {
          status: 413,
          headers: { "content-type": "text/plain" }
        })
        const parsed413 = yield* Effect.promise(() => readSarahApiJson(plain413))
        assert.isFalse(parsed413.ok)
        assert.strictEqual(parsed413.status, 413)
        assert.strictEqual(parsed413.errorMessage, "Audio recording exceeded upload limit.")

        // 2. Nested /api/auth/me shape parses principal + github status accurately
        const authSummary = parseAuthMeSummary({
          authenticated: true,
          signedIn: true,
          workosEnabled: true,
          principal: { label: "Chris David", email: "chris@openagents.com" },
          github: { connected: true, login: "christopherdavid" }
        })
        assert.isTrue(authSummary.signedIn)
        assert.strictEqual(authSummary.label, "Chris David")
        assert.strictEqual(authSummary.email, "chris@openagents.com")
        assert.isTrue(authSummary.githubConnected)
        assert.strictEqual(authSummary.githubLogin, "christopherdavid")

        // 3. Combined >2.6M base64 voice turn splits into two bounded POSTs (< 2.7 MB each)
        const bigSamples = new Int16Array(560_000) // ~1.12 MB raw ~= 1.49 MB base64 each -> ~3.0 MB combined
        bigSamples.fill(1024)
        const wavB64 = encodeUint8ToBase64(encodePcm16SamplesToWavBytes(bigSamples, 24_000).wavBytes)
        const postSizes: Array<number> = []
        const blobs = new Map<string, string>()

        const snap = yield* Effect.promise(() =>
          uploadBoundedSarahVoiceTurn<{ readonly okSnap: boolean }>({
            endpoint: "/api/public/sarah-agent/voice-turn",
            sessionToken: "se1.test",
            turn: {
              userText: "Check my workspace",
              assistantText: "Opening workspace panel now",
              actions: [],
              userAudioWavBase64: wavB64,
              userAudioSampleRateHz: 16_000,
              userAudioDurationMs: 35_000,
              assistantAudioWavBase64: wavB64,
              assistantAudioSampleRateHz: 24_000,
              assistantAudioDurationMs: 23_000
            },
            fetchFn: async (_url, init) => {
              const bodyStr = String(init.body ?? "")
              postSizes.push(bodyStr.length)
              return new Response(
                JSON.stringify({
                  ok: true,
                  savedAudio: [{ audioId: `aud_${postSizes.length}`, role: postSizes.length === 1 ? "user" : "assistant" }],
                  snapshot: { okSnap: true }
                }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            },
            localBlobUrlsByAudioId: blobs
          })
        )
        assert.strictEqual(postSizes.length, 2, "must split combined >2.6M base64 WAVs into 2 POSTs")
        for (const sz of postSizes) {
          assert.isBelow(sz, 3_000_000, "every voice-turn POST must stay well under Vercel 4.5 MB limit")
        }
        assert.deepStrictEqual(snap, { okSnap: true })

        // 4. Transcript-only fallback succeeds even if audio POST is rejected with 413
        const fallbackCalls: Array<Record<string, unknown>> = []
        const fallbackSnap = yield* Effect.promise(() =>
          uploadBoundedSarahVoiceTurn<{ readonly savedTranscriptOnly: boolean }>({
            endpoint: "/api/public/sarah-agent/voice-turn",
            sessionToken: "se1.test",
            turn: {
              userText: "Save my transcript",
              assistantText: "Saved cleanly",
              actions: [],
              userAudioWavBase64: wavB64.slice(0, 8_000),
              userAudioSampleRateHz: 16_000,
              userAudioDurationMs: 100
            },
            fetchFn: async (_url, init) => {
              const parsedBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>
              fallbackCalls.push(parsedBody)
              if (parsedBody["userAudioWavBase64"]) {
                return new Response("Request Entity Too Large", { status: 413 })
              }
              return new Response(
                JSON.stringify({ ok: true, snapshot: { savedTranscriptOnly: true } }),
                { status: 200, headers: { "content-type": "application/json" } }
              )
            },
            localBlobUrlsByAudioId: new Map()
          })
        )
        assert.strictEqual(fallbackCalls.length, 2)
        assert.deepStrictEqual(fallbackSnap, { savedTranscriptOnly: true })
      })
  )
})
