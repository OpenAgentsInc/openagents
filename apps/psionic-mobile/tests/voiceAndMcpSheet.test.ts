import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"
import type {
  MobileBridgeRpcMethod,
  MobileBridgeRpcParams,
  MobileBridgeRpcResult
} from "../src/bridge.ts"
import {
  admitVoiceGatewayEndpoint,
  buildSessionDeepLink,
  computeVadRmsQ15,
  evaluateEchoBargeInQ15,
  LiveActivityThrottleController,
  MobileClientMcpConsentCoordinator,
  MobileVoiceDuplexController,
  parseClientMcpSseFrame
} from "../src/voiceAndMcpSheet.ts"

describe("Full-Duplex Voice, Consent-Gated Mobile MCP & Live Activity Throttle (#15047)", () => {
  it("routes voice strictly via https://openagents.com/api/v1 or paired host and blocks direct upstream endpoints", () => {
    expect(admitVoiceGatewayEndpoint("https://openagents.com/api/v1")).toEqual({
      ok: true,
      normalizedUrl: "https://openagents.com/api/v1",
      routeMode: "openagents_cloud"
    })
    expect(admitVoiceGatewayEndpoint("https://staging.openagents.com/api/v1/realtime")).toEqual({
      ok: true,
      normalizedUrl: "https://staging.openagents.com/api/v1/realtime",
      routeMode: "openagents_cloud"
    })
    expect(
      admitVoiceGatewayEndpoint("http://192.168.1.42:49375/api/voice", [
        "http://192.168.1.42:49375"
      ])
    ).toEqual({
      ok: true,
      normalizedUrl: "http://192.168.1.42:49375/api/voice",
      routeMode: "paired_host"
    })

    // Forbidden direct upstream endpoints MUST fail closed
    expect(
      admitVoiceGatewayEndpoint("https://generativelanguage.googleapis.com/v1beta/models").ok
    ).toBe(false)
    expect(admitVoiceGatewayEndpoint("https://aiplatform.googleapis.com/v1/projects").ok).toBe(false)
    expect(admitVoiceGatewayEndpoint("https://api.openai.com/v1/realtime").ok).toBe(false)
    expect(admitVoiceGatewayEndpoint("https://api.elevenlabs.io/v1/text-to-speech").ok).toBe(false)
    expect(admitVoiceGatewayEndpoint("https://untrusted.example.com/api/v1").ok).toBe(false)
  })

  it("suppresses speaker self-echo across 120-250ms tail while admitting <250ms human barge-in", async () => {
    const rpcCalls: Array<{ method: MobileBridgeRpcMethod; params?: MobileBridgeRpcParams }> = []
    let bargeInCallbacks = 0
    const controller = new MobileVoiceDuplexController({
      invokeRpc: async (method, params): Promise<MobileBridgeRpcResult> => {
        rpcCalls.push({ method, ...(params ? { params } : {}) })
        return { ok: true, active: method === "voice.startDuplex", aecEnabled: true }
      },
      onBargeIn: () => {
        bargeInCallbacks += 1
      }
    })

    // Rejects direct upstream start attempt before touching native bridge
    await expect(
      controller.start({ gatewayUrl: "https://generativelanguage.googleapis.com/v1beta" })
    ).rejects.toThrow(/forbidden/i)
    expect(rpcCalls).toHaveLength(0)

    await controller.start({
      hostId: "srv_mac",
      sessionID: "ses_1",
      gatewayUrl: "https://openagents.com/api/v1"
    })
    expect(controller.getSnapshot().orbState).toBe("listening")
    expect(controller.getSnapshot().aecEnabled).toBe(true)

    // Verify Q15 PCM RMS parity
    const pcmSym = new Uint8Array([0xa0, 0x0f, 0x60, 0xf0]) // +4000, -4000
    expect(computeVadRmsQ15(pcmSym, 2)).toBe(4000)

    // Speaker plays TTS at 4000 Q15 at t = 1000 ms -> dynamic threshold = 4000*1.5 + 492 = 6492
    controller.recordSpeakerPlaybackFrame(4000, 1000)
    expect(controller.getSnapshot().orbState).toBe("speaking")

    // Open-speaker echo coupling at 5800 Q15 (above base 2130, below 6492) MUST NOT self-interrupt
    expect(controller.ingestMicFrame(5800, 1040).bargedIn).toBe(false)
    expect(controller.ingestMicFrame(5800, 1060).bargedIn).toBe(false)
    expect(controller.getSnapshot().orbState).toBe("speaking")
    expect(bargeInCallbacks).toBe(0)

    // Genuine human interruption at 7200 Q15 across 2 x 20ms frames -> 20ms (<250ms!) barge-in
    expect(controller.ingestMicFrame(7200, 1080).bargedIn).toBe(false)
    const barged = controller.ingestMicFrame(7200, 1100)
    expect(barged.bargedIn).toBe(true)
    expect(barged.state.orbState).toBe("listening")
    expect(barged.state.lastBargeInLatencyMs).toBeLessThan(250)
    expect(bargeInCallbacks).toBe(1)

    // Verify 120-250ms decaying tail vs >250ms expiry parity
    expect(
      evaluateEchoBargeInQ15({
        micRms: 5600,
        speakerRefRms: 4000,
        echoTailMs: 180,
        noiseFloorRms: 500,
        consecutiveSpeechFrames: 2
      })
    ).toBe(true)
    expect(
      evaluateEchoBargeInQ15({
        micRms: 2200,
        speakerRefRms: 4000,
        echoTailMs: 260,
        noiseFloorRms: 500,
        consecutiveSpeechFrames: 2
      })
    ).toBe(true)
  })

  it("never executes reverse mobile MCP calls silently without explicit user confirmation", async () => {
    const rpcCalls: Array<{ method: MobileBridgeRpcMethod; params?: MobileBridgeRpcParams }> = []
    const replies: Array<{
      callId: string
      approved: boolean
      result?: unknown
      error?: string | undefined
    }> = []

    const coordinator = new MobileClientMcpConsentCoordinator({
      invokeRpc: async (method, params): Promise<MobileBridgeRpcResult> => {
        rpcCalls.push({ method, ...(params ? { params } : {}) })
        if (method === "device.openExternalUrl") {
          return { ok: true, openedUrl: params?.url }
        }
        return { ok: true, shared: true }
      },
      postReply: async (reply) => {
        replies.push({
          callId: reply.callId,
          approved: reply.approved,
          ...(reply.result !== undefined ? { result: reply.result } : {}),
          ...(reply.error !== undefined ? { error: reply.error } : {})
        })
        return { status: 200 }
      },
      capturePhoto: async () => ({
        attachments: [{ fileName: "snap.jpg", mediaType: "image/jpeg" }]
      })
    })

    // 1. Ingest `mobile.open_url` SSE frame -> ZERO RPC calls before user tap!
    coordinator.ingestSseFrame({
      streamId: "sse_1",
      hostId: "srv_mac",
      kind: "event",
      eventType: "client_mcp.request",
      data: JSON.stringify({
        type: "client_mcp.request",
        data: {
          callId: "cmcp_1",
          sessionID: "ses_abc",
          toolName: "mobile.open_url",
          args: { url: "https://openagents.com/docs" },
          expiresAtMs: Date.now() + 60_000
        }
      })
    })
    expect(rpcCalls).toHaveLength(0)
    expect(replies).toHaveLength(0)
    expect(coordinator.getActivePrompt()?.callId).toBe("cmcp_1")

    // 2. Deny `cmcp_1` -> ZERO native bridge calls, replies `{ approved: false }`
    await coordinator.denyCall("cmcp_1")
    expect(rpcCalls).toHaveLength(0)
    expect(replies).toEqual([
      {
        callId: "cmcp_1",
        approved: false,
        error: "Denied on mobile device"
      }
    ])

    // 3. Ingest `mobile.open_url` (`cmcp_2`) and explicitly confirm -> executes RPC + posts result
    coordinator.ingestSseFrame({
      streamId: "sse_1",
      hostId: "srv_mac",
      kind: "event",
      eventType: "client_mcp.request",
      data: JSON.stringify({
        callId: "cmcp_2",
        sessionID: "ses_abc",
        toolName: "mobile.open_url",
        args: { url: "https://openagents.com" },
        expiresAtMs: Date.now() + 60_000
      })
    })
    expect(rpcCalls).toHaveLength(0)
    await coordinator.confirmCall("cmcp_2")
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]?.method).toBe("device.openExternalUrl")
    expect(replies[1]).toEqual({
      callId: "cmcp_2",
      approved: true,
      result: { openedUrl: "https://openagents.com" }
    })
  })

  it("throttles Live Activity running updates to >= 1.5s and holds completed state for 25s", () => {
    vi.useFakeTimers()
    try {
      let fakeNow = 10_000
      const updates: Array<MobileBridgeRpcParams> = []
      const liveCtl = new LiveActivityThrottleController({
        now: () => fakeNow,
        invokeRpc: async (_method, params) => {
          if (params) updates.push(params)
          return { ok: true, activityActive: params?.phase !== "dismiss" }
        }
      })

      // First running update dispatches immediately
      liveCtl.pushUpdate({
        sessionID: "ses_live",
        hostId: "srv_mac",
        title: "Refactor auth",
        phase: "running",
        stepLabel: "Reading files",
        stepNumber: 1
      })
      expect(updates).toHaveLength(1)
      expect(updates[0]?.deepLinkUrl).toBe(buildSessionDeepLink("ses_live", "srv_mac"))

      // Rapid updates at +300ms and +800ms are coalesced until 1500ms
      fakeNow = 10_300
      liveCtl.pushUpdate({
        sessionID: "ses_live",
        hostId: "srv_mac",
        title: "Refactor auth",
        phase: "running",
        stepLabel: "Editing server.ts",
        stepNumber: 2
      })
      fakeNow = 10_800
      liveCtl.pushUpdate({
        sessionID: "ses_live",
        hostId: "srv_mac",
        title: "Refactor auth",
        phase: "running",
        stepLabel: "Running vitest",
        stepNumber: 3
      })
      expect(updates).toHaveLength(1)

      fakeNow = 11_500
      vi.advanceTimersByTime(1_500)
      expect(updates).toHaveLength(2)
      expect(updates[1]?.stepLabel).toBe("Running vitest")

      // Completion flushes immediately and holds for 25s before dismiss
      fakeNow = 12_000
      liveCtl.pushUpdate({
        sessionID: "ses_live",
        hostId: "srv_mac",
        title: "Refactor auth",
        phase: "completed",
        stepLabel: "Done"
      })
      expect(updates).toHaveLength(3)
      expect(updates[2]?.phase).toBe("completed")

      vi.advanceTimersByTime(24_999)
      expect(updates).toHaveLength(3)
      vi.advanceTimersByTime(1)
      expect(updates).toHaveLength(4)
      expect(updates[3]?.phase).toBe("dismiss")

      liveCtl.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  const origWin = Object.getOwnPropertyDescriptor(globalThis, "window")
  const origLs = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  afterEach(() => {
    if (origWin) Object.defineProperty(globalThis, "window", origWin)
    else delete (globalThis as Record<string, unknown>)["window"]
    if (origLs) Object.defineProperty(globalThis, "localStorage", origLs)
    else delete (globalThis as Record<string, unknown>)["localStorage"]
  })

  it("mounts PsionicMobileApp, toggles full-duplex voice sheet, and settles client_mcp.request only after explicit Allow once tap", async () => {
    const openedExternalUrls: Array<string> = []
    const clientMcpReplies: Array<Record<string, unknown>> = []
    let pendingReturned = false

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, id: "srv_voice_mcp_1" }))
        return
      }
      if (url.pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            sessions: [
              {
                id: "ses_voice_1",
                title: "Ship voice & MCP",
                status: "idle",
                updatedAt: new Date().toISOString()
              }
            ]
          })
        )
        return
      }
      if (url.pathname === "/api/catalog/session") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (url.pathname === "/api/session/ses_voice_1" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: "ses_voice_1",
            title: "Ship voice & MCP",
            status: "idle"
          })
        )
        return
      }
      if (url.pathname === "/api/session/ses_voice_1/snapshot") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ session: { id: "ses_voice_1", status: "idle" }, entries: [], pendingApprovals: [] }))
        return
      }
      if (url.pathname === "/api/session/ses_voice_1/diff") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ diffs: [] }))
        return
      }
      if (url.pathname === "/api/session/ses_voice_1/client-mcp/pending" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        if (!pendingReturned) {
          pendingReturned = true
          res.end(
            JSON.stringify({
              sessionID: "ses_voice_1",
              requests: [
                {
                  callId: "cmcp_e2e_1",
                  sessionID: "ses_voice_1",
                  toolName: "mobile.open_url",
                  args: { url: "https://openagents.com/docs" },
                  expiresAtMs: Date.now() + 60_000
                }
              ]
            })
          )
        } else {
          res.end(JSON.stringify({ sessionID: "ses_voice_1", requests: [] }))
        }
        return
      }
      if (url.pathname === "/api/session/ses_voice_1/client-mcp/reply" && req.method === "POST") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          clientMcpReplies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ ok: true, callId: "cmcp_e2e_1", approved: true }))
        })
        return
      }
      if (url.pathname === "/api/session/ses_voice_1/upload") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ uploads: [] }))
        return
      }
      if (url.pathname === "/api/session/ses_voice_1/log" || url.pathname === "/api/event") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
        res.write(": connected\n\n")
        if (url.pathname.endsWith("/log") && url.searchParams.get("follow") !== "true") {
          res.end()
        }
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      const store = new Map<string, string>([
        [
          "oa_mobile_dev_hosts",
          JSON.stringify([
            {
              hostId: "srv_voice_mcp_1",
              displayName: "Studio Mac",
              authority: `127.0.0.1:${port}`,
              platform: "darwin",
              reachability: "connected",
              activeRouteKind: "lan",
              activeUrl: origin,
              rttMs: 2,
              candidateUrls: [{ kind: "lan", url: origin }],
              token: "pss1.voice_mcp_tok"
            }
          ])
        ]
      ])
      Object.defineProperty(globalThis, "localStorage", {
        value: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => {
            store.set(k, v)
          },
          removeItem: (k: string) => {
            store.delete(k)
          },
          clear: () => {
            store.clear()
          }
        },
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" },
          open: (url: string) => {
            openedExternalUrls.push(url)
            return null
          }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          // Open live session from Inbox
          yield* play.expect(Locator.testId("open-live-ses_voice_1")).toExist()
          yield* play.click(Locator.testId("open-live-ses_voice_1"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 50)))

          // 1. Reverse Mobile MCP Consent Sheet appears automatically — ZERO silent execution before tap!
          yield* play.expect(Locator.testId("pm-client-mcp-consent-sheet")).toHaveText(/Device access/)
          yield* play.expect(Locator.testId("pm-client-mcp-action-row")).toHaveText(/Open link/)
          expect(openedExternalUrls).toEqual([])
          expect(clientMcpReplies).toEqual([])

          // Explicit user tap on "Allow once" executes capability and posts /client-mcp/reply
          yield* play.click(Locator.testId("pm-client-mcp-allow-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))
          expect(openedExternalUrls).toEqual(["https://openagents.com/docs"])
          expect(clientMcpReplies).toHaveLength(1)
          expect(clientMcpReplies[0]).toMatchObject({
            callId: "cmcp_e2e_1",
            approved: true,
            result: { openedUrl: "https://openagents.com/docs" }
          })

          // 2. Open full-duplex hardware-AEC Voice sheet from composer and toggle Start -> Mute -> End
          yield* play.click(Locator.testId("composer-voice-btn"))
          yield* play.expect(Locator.testId("pm-voice-duplex-sheet")).toHaveText(/Echo guard/)
          yield* play.expect(Locator.testId("pm-voice-toggle-btn")).toHaveText("Start voice")

          yield* play.click(Locator.testId("pm-voice-toggle-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 20)))
          yield* play.expect(Locator.testId("pm-voice-toggle-btn")).toHaveText("End voice")
          yield* play.expect(Locator.testId("pm-voice-mute-btn")).toHaveText("Mute")

          yield* play.click(Locator.testId("pm-voice-mute-btn"))
          yield* play.expect(Locator.testId("pm-voice-mute-btn")).toHaveText("Unmute")

          yield* play.click(Locator.testId("pm-voice-toggle-btn"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 20)))
          yield* play.expect(Locator.testId("pm-voice-toggle-btn")).toHaveText("Start voice")
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it("auto-rejects unsafe mobile.open_url schemes (javascript:, file:, data:) before entering consent queue", async () => {
    const replies: Array<{ callId: string; approved: boolean; error?: string }> = []
    const coordinator = new MobileClientMcpConsentCoordinator({
      postReply: async (r) => {
        replies.push({ callId: r.callId, approved: r.approved, ...(r.error ? { error: r.error } : {}) })
        return { status: 200 }
      }
    })

    for (const [idx, badUrl] of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>"
    ].entries()) {
      const frame = {
        streamId: "sse_bad",
        hostId: "srv_1",
        kind: "event" as const,
        eventType: "client_mcp.request",
        data: JSON.stringify({
          callId: `cmcp_bad_${idx}`,
          sessionID: "ses_1",
          toolName: "mobile.open_url",
          args: { url: badUrl }
        })
      }
      expect(parseClientMcpSseFrame(frame)).toBeNull()
      expect(coordinator.ingestSseFrame(frame)).toBeUndefined()
    }

    expect(coordinator.getPendingQueue()).toHaveLength(0)
    await new Promise((r) => setTimeout(r, 10))
    expect(replies).toHaveLength(3)
    expect(replies.every((r) => r.approved === false)).toBe(true)
  })
})
