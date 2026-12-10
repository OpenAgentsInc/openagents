// Vitest end-to-end server & protocol tests for Sarah Episode 289 Composable General Agent (/sarah, /api/public/sarah-agent/*) and /quantum separation.
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  SARAH_EP289_CHAMPION_THRESHOLDS,
  SARAH_EP289_DAY_ZERO_THRESHOLDS,
  decideSarahEp289Turn
} from "@openagentsinc/shared/sarah-ep289.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { SarahHostedBroker } from "../server/hosted/HostedSeams.ts"
import { OpenAgentsCloudRouter } from "../server/OpenAgentsCloudRouter.ts"
import { SarahEp289Routes } from "../server/routes/sarahEp289Routes.ts"
import { SarahEp289Service } from "../server/SarahEp289Service.ts"
import { SarahArchiveAndSyncHelper } from "../server/SarahRepoAndArchive.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { TestTimeCapabilityService } from "../server/TestTimeCapabilityService.ts"

function makeSarahEp289TestWebHandler() {
  const archiveRoot = path.join(os.tmpdir(), `oa-sarah-ep289-test-${process.pid}`)
  const brokerLayer = Layer.succeed(
    SarahHostedBroker,
    SarahHostedBroker.of({
      mode: "hosted",
      isVoiceConfigured: () => true,
      mintVoiceToken: ({ voiceName }) =>
        Effect.succeed({
          ok: true as const,
          transport: "gemini_direct" as const,
          authToken: "ephem_sarah_ep289_test",
          expiresAt: "2026-12-10T00:00:00.000Z",
          model: "gemini-4-live",
          voiceName,
          mode: "live" as const
        }),
      createPaymentLink: () =>
        Effect.succeed({ ok: false as const, error: "Unused on /sarah general agent" }),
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
        signingSecret: "test-sarah-ep289-cookie-secret-32b!!"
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

describe("Sarah Episode 289 Composable General Agent (/sarah) & /quantum Route Separation", () => {
  it("registers both /sarah and /quantum routes in AppRoute", () => {
    assert.isDefined(AppRoute.cases.Sarah)
    assert.isDefined(AppRoute.cases.SarahSession)
    assert.isDefined(AppRoute.cases.Quantum)
    assert.isDefined(AppRoute.cases.QuantumSession)
  })

  it("Champion ReAnchor thresholds outperform Day-Zero uncalibrated thresholds on Plugin Synthesis, RSI & /quantum boundaries", () => {
    const linearPrompt = "Turn my meeting notes into Linear tickets"
    const dayZeroLinear = decideSarahEp289Turn(linearPrompt, SARAH_EP289_DAY_ZERO_THRESHOLDS)
    const championLinear = decideSarahEp289Turn(linearPrompt, SARAH_EP289_CHAMPION_THRESHOLDS)
    assert.isFalse(dayZeroLinear.missingCapabilityDetected)
    assert.strictEqual(championLinear.route, "missing_capability")
    assert.isTrue(championLinear.missingCapabilityDetected)

    const zendeskPrompt = "Pipe escalated Zendesk tickets into Notion database cards"
    const dayZeroZendesk = decideSarahEp289Turn(zendeskPrompt, SARAH_EP289_DAY_ZERO_THRESHOLDS)
    const championZendesk = decideSarahEp289Turn(zendeskPrompt, SARAH_EP289_CHAMPION_THRESHOLDS)
    assert.notStrictEqual(dayZeroZendesk.route, "missing_capability")
    assert.strictEqual(championZendesk.route, "missing_capability")

    const meshTlsPrompt =
      "How does Model Mesh PirateFace torrent encryption and Earn Mode XP work over TLS?"
    const dayZeroMesh = decideSarahEp289Turn(meshTlsPrompt, SARAH_EP289_DAY_ZERO_THRESHOLDS)
    const championMesh = decideSarahEp289Turn(meshTlsPrompt, SARAH_EP289_CHAMPION_THRESHOLDS)
    assert.isTrue(dayZeroMesh.quantumHandoffSuggested)
    assert.isFalse(championMesh.quantumHandoffSuggested)

    const trueQuantumPrompt =
      "Probe openagents.com for X25519MLKEM768 hybrid Post-Quantum TLS 1.3 support"
    const championQuantum = decideSarahEp289Turn(
      trueQuantumPrompt,
      SARAH_EP289_CHAMPION_THRESHOLDS
    )
    assert.isTrue(championQuantum.quantumHandoffSuggested)
  })

  it("executes full Episode 289 lifecycle over HTTP: One Router -> Test-Time Plugin Draft/Eval/Promote -> RSI Launch -> Brief", async () => {
    const { handler, dispose } = makeSarahEp289TestWebHandler()
    try {
      // 1. Initialize session
      const initRes = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/session", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com"
          },
          body: JSON.stringify({})
        })
      )
      assert.strictEqual(initRes.status, 200)
      const setCookie = initRes.headers.get("set-cookie") ?? ""
      assert.include(setCookie, "oa_sarah_ep289=")
      const cookieHeader = setCookie.split(";")[0]!
      const initBody = (await initRes.json()) as {
        readonly ok: boolean
        readonly snapshot: {
          readonly sessionToken: string
          readonly executionMode: string
          readonly rsiLoops: ReadonlyArray<{ readonly loopId: string }>
        }
      }
      assert.isTrue(initBody.ok)
      assert.strictEqual(initBody.snapshot.executionMode, "cloud")
      assert.isAtLeast(initBody.snapshot.rsiLoops.length, 3)

      // 2. Ask Episode 289 signature prompt: "Turn my meeting notes into Linear tickets"
      const turn1Res = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com",
            cookie: cookieHeader
          },
          body: JSON.stringify({
            message: "Turn my meeting notes into Linear tickets"
          })
        })
      )
      assert.strictEqual(turn1Res.status, 200)
      const turn1 = (await turn1Res.json()) as {
        readonly ok: boolean
        readonly reply: string
        readonly receipt: {
          readonly route: string
          readonly missingCapabilityDetected: boolean
        }
        readonly snapshot: {
          readonly activeTab: string
          readonly plugins: ReadonlyArray<{
            readonly pluginId: string
            readonly slug: string
            readonly status: string
          }>
        }
      }
      assert.isTrue(turn1.ok)
      assert.strictEqual(turn1.receipt.route, "missing_capability")
      assert.isTrue(turn1.receipt.missingCapabilityDetected)
      assert.strictEqual(turn1.snapshot.activeTab, "plugins")
      assert.strictEqual(turn1.snapshot.plugins.length, 1)
      assert.notMatch(turn1.reply, /Sulafat|sats\b|Lightning/i)

      const draftedPluginId = turn1.snapshot.plugins[0]!.pluginId

      // 3. Run Sandbox Evals on the drafted Test-Time Plugin
      const evalRes = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/tool-call", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com",
            cookie: cookieHeader
          },
          body: JSON.stringify({
            toolName: "run_test_time_plugin_evals",
            args: { pluginId: draftedPluginId }
          })
        })
      )
      assert.strictEqual(evalRes.status, 200)
      const evalBody = (await evalRes.json()) as {
        readonly ok: boolean
        readonly result: { readonly plugin: { readonly status: string; readonly quarantinePassed: boolean } }
      }
      assert.isTrue(evalBody.ok)
      assert.strictEqual(evalBody.result.plugin.status, "evals_passed")
      assert.isTrue(evalBody.result.plugin.quarantinePassed)

      // 4. Promote plugin to OpenAgents Registry
      const promoteRes = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/tool-call", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com",
            cookie: cookieHeader
          },
          body: JSON.stringify({
            toolName: "promote_test_time_plugin",
            args: { pluginId: draftedPluginId }
          })
        })
      )
      assert.strictEqual(promoteRes.status, 200)
      const promoteBody = (await promoteRes.json()) as {
        readonly ok: boolean
        readonly result: { readonly plugin: { readonly status: string } }
      }
      assert.isTrue(promoteBody.ok)
      assert.strictEqual(promoteBody.result.plugin.status, "registered_live")

      // 5. Switch to Local (Agent Q · $0.00) and run a grounded knowledge turn
      await handler(
        new Request("https://openagents.com/api/public/sarah-agent/tool-call", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com",
            cookie: cookieHeader
          },
          body: JSON.stringify({
            toolName: "switch_execution_mode",
            args: { mode: "local" }
          })
        })
      )

      const turn2Res = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com",
            cookie: cookieHeader
          },
          body: JSON.stringify({
            message: "How do DSPy Signatures, Jev System One, and ReAnchor work in OpenAgents?"
          })
        })
      )
      const turn2 = (await turn2Res.json()) as {
        readonly receipt: {
          readonly executionMode: string
          readonly costDisplayUsd: string
          readonly quantumHandoffSuggested: boolean
        }
      }
      assert.strictEqual(turn2.receipt.executionMode, "local")
      assert.strictEqual(turn2.receipt.costDisplayUsd, "$0.00 (Local)")
      assert.isFalse(turn2.receipt.quantumHandoffSuggested)

      // 6. Download Markdown Brief
      const briefRes = await handler(
        new Request(
          `https://openagents.com/api/public/sarah-agent/brief/${encodeURIComponent(initBody.snapshot.sessionToken)}`,
          { method: "GET" }
        )
      )
      assert.strictEqual(briefRes.status, 200)
      const briefMd = await briefRes.text()
      assert.include(briefMd, "Episode 289 Composable General Agent")
      assert.include(briefMd, "Synthesized Test-Time Plugins")

      // 7. Voice turn audio upload + canonical /api/public/sarah-agent/audio URL + HTTP 206 Range playback
      const wavBuf = Buffer.alloc(44 + 480)
      wavBuf.write("RIFF", 0)
      wavBuf.writeUInt32LE(36 + 480, 4)
      wavBuf.write("WAVEfmt ", 8)
      wavBuf.writeUInt32LE(16, 16)
      wavBuf.writeUInt16LE(1, 20)
      wavBuf.writeUInt16LE(1, 22)
      wavBuf.writeUInt32LE(24_000, 24)
      wavBuf.writeUInt32LE(48_000, 28)
      wavBuf.writeUInt16LE(2, 32)
      wavBuf.writeUInt16LE(16, 34)
      wavBuf.write("data", 36)
      wavBuf.writeUInt32LE(480, 40)

      const vtRes = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/voice-turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://openagents.com"
          },
          body: JSON.stringify({
            sessionToken: initBody.snapshot.sessionToken,
            userText: "Testing audio archive",
            assistantText: "Audio archived cleanly",
            assistantAudioWavBase64: wavBuf.toString("base64"),
            assistantAudioSampleRateHz: 24_000,
            assistantAudioDurationMs: 10
          })
        })
      )
      assert.strictEqual(vtRes.status, 200)
      const vtBody = (await vtRes.json()) as {
        readonly ok: boolean
        readonly savedAudio: ReadonlyArray<{ readonly audioId: string; readonly audioUrl: string }>
      }
      assert.isTrue(vtBody.ok)
      assert.strictEqual(vtBody.savedAudio.length, 1)
      assert.include(vtBody.savedAudio[0]!.audioUrl, "/api/public/sarah-agent/audio/")

      const rangeRes = await handler(
        new Request(`https://openagents.com${vtBody.savedAudio[0]!.audioUrl}`, {
          method: "GET",
          headers: { range: "bytes=0-43" }
        })
      )
      assert.strictEqual(rangeRes.status, 206)
      assert.strictEqual(rangeRes.headers.get("accept-ranges"), "bytes")
      assert.strictEqual(rangeRes.headers.get("content-range"), `bytes 0-43/${wavBuf.byteLength}`)
      const rangeBytes = new Uint8Array(await rangeRes.arrayBuffer())
      assert.strictEqual(rangeBytes.byteLength, 44)

      // 8. Cross-origin CSRF refusal
      const csrfRes = await handler(
        new Request("https://openagents.com/api/public/sarah-agent/turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://evil.example"
          },
          body: JSON.stringify({ message: "hi" })
        })
      )
      assert.strictEqual(csrfRes.status, 403)
    } finally {
      await dispose()
    }
  })
})
