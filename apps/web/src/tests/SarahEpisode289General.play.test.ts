// @vitest-environment happy-dom
// Vitest HtmlPlay UI flow test for SarahEp289Page (/sarah) and Quantum separation (/quantum).
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { SarahEp289Page } from "../client/pages/SarahEp289Page.ts"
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
  it.effect("renders /sarah as orb-at-rest, opens Episode 289 workbench, and synthesizes a Test-Time Plugin", () =>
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
          return new Response(
            JSON.stringify({ signedIn: false, workosEnabled: true }),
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

        // 1. At rest (#14434 invariant): orb alone, zero captions, zero Sulafat leaks
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-ep289-page")).toHaveAttribute("data-rest", "true")
        yield* play.expect(Locator.testId("sarah-voice-orb")).toExist()
        yield* play.expect(Locator.text("Sulafat")).toBeAbsent()

        // 2. Click keyboard button to open Episode 289 Workbench
        yield* play.click(Locator.testId("sarah-open-workbench"))
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-ep289-router-deck")).toExist()
        yield* play.expect(Locator.testId("sarah-header-quantum-link")).toExist()
        yield* play.expect(Locator.text("Sulafat")).toBeAbsent()
        yield* play.expect(Locator.text("SARAH · COMPOSABLE GENERAL AGENT")).toExist()

        // 3. Switch to Plugins tab and draft "Turn my meeting notes into Linear tickets"
        yield* play.click(Locator.testId("sarah-tab-plugins"))
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-ep289-plugin-deck")).toExist()
        yield* play.click(Locator.testId("sarah-plugin-draft-btn"))
        yield* flushAsync
        yield* play.expect(Locator.testId("sarah-plugin-list")).toExist()

        // 4. Verify QuantumPage (SarahPage) mounts cleanly via HtmlPlay too
        const quantumPlay = yield* HtmlPlay.make(SarahPage, {})
        yield* flushAsync
        yield* quantumPlay.expect(Locator.testId("sarah-voice-orb")).toExist()
      } finally {
        globalThis.fetch = origFetch
        yield* Effect.promise(() => dispose())
      }
    }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
  )
})
