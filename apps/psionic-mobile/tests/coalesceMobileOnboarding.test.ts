import { verifyCapabilityGrantChain } from "@openagentsinc/coalesce"
import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"
import {
  MOBILE_ONBOARDING_TIER_BY_PATH,
  MOBILE_ROOT_CAPABILITY_GRANTS,
  canScanQrViaRootGrant,
  controlRemoteHostQuickstartJob,
  ejectRemoteHostModel,
  fetchRemoteHostQuickstartView,
  triggerRemoteHostQuickstart
} from "../src/coalesceMobileOnboarding.ts"
import { evaluateOfflineOnDeviceReadiness } from "../src/edgeDecoderUi.ts"
import { findMobileScreenPreset } from "../src/screenAtlas.ts"
import {
  ALL_MOBILE_CLIENT_MCP_TOOLS,
  MobileClientMcpConsentCoordinator,
  type MobileClientMcpTool,
  parseClientMcpSseFrame,
  renderClientMcpConsentSheet
} from "../src/voiceAndMcpSheet.ts"

describe("Coalesce Mobile 3-Path Onboarding, Remote Host Quickstart & Offline LocalOnDevice (#15127)", () => {
  it("switches across Cloud, Computer, and Offline paths and themes (psionic | darklit | arcade) inside PsionicMobileApp", async () => {
    expect(MOBILE_ONBOARDING_TIER_BY_PATH).toEqual({
      cloud: "OpenAgentsCloud",
      pair: "PairedHost",
      offline: "LocalOnDevice"
    })
    expect(canScanQrViaRootGrant()).toBe(true)
    expect(verifyCapabilityGrantChain(MOBILE_ROOT_CAPABILITY_GRANTS, ["plugin/untrusted"], "camera")).toBe(
      false
    )

    const cloudPreset = findMobileScreenPreset("onboarding-cloud")!
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: cloudPreset.model })
        yield* play
          .expect(Locator.testId("psionic-mobile-root"))
          .toHaveAttribute("data-color-theme", "psionic")
        yield* play.expect(Locator.testId("pm-onboarding-path-cloud")).toExist()
        yield* play.expect(Locator.testId("pm-cloud-inspector-card")).toHaveText(/\$5\.00 free credits/)
        yield* play.expect(Locator.testId("pm-cloud-passkey-btn")).toHaveText("Log in")

        // Switch to Computer path (PairedHost)
        yield* play.click("Computer")
        yield* play.expect(Locator.testId("pm-onboarding-path-pair")).toExist()
        yield* play.expect(Locator.testId("pm-pair-inspector-card")).toHaveText(/Pair your computer/)

        // Switch to Offline path (LocalOnDevice)
        yield* play.click("Offline")
        yield* play.expect(Locator.testId("pm-onboarding-path-offline")).toExist()
        yield* play.expect(Locator.testId("pm-offline-tier-list")).toHaveText(/Zealot 96M/)
        yield* play.expect(Locator.testId("pm-offline-tier-list")).toHaveText(/Dragoon 300M/)
        yield* play.expect(Locator.testId("pm-offline-tier-list")).toHaveText(/Compact PQ4A/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("drives remote host /api/setup/status, /api/local-models/quickstart, pause/resume, and /eject over CoalesceControlPort", async () => {
    const calls: Array<{ method: string; path: string; body?: unknown }> = []
    const fakeRequestHostJson = async <T>(
      _hostId: string,
      method: "GET" | "POST" | "DELETE",
      path: string,
      options?: { readonly body?: unknown }
    ) => {
      calls.push({ method, path, ...(options?.body !== undefined ? { body: options.body } : {}) })
      if (path === "/api/setup/status") {
        return {
          status: 200,
          rawBody: "",
          data: {
            local: {
              hardwareTier: "pq4a-ready",
              recommendedPackId: "pq4a-1224-zeratul-3tier",
              recommendedPackName: "PQ4A 1224",
              recommendedDownloadBytes: 8_589_934_592,
              reusableBlobSavedBytes: 1_073_741_824,
              zeratulStack: { s2Loaded: false }
            }
          } as unknown as T
        }
      }
      if (path === "/api/local-models/jobs") {
        return {
          status: 200,
          rawBody: "",
          data: {
            activeJob: { jobId: "job_77", stage: "models", percent: 42, error: null }
          } as unknown as T
        }
      }
      if (path === "/api/local-models/quickstart") {
        return { status: 202, rawBody: "", data: { jobId: "job_77" } as unknown as T }
      }
      return { status: 200, rawBody: "", data: { ok: true } as unknown as T }
    }

    const view = await fetchRemoteHostQuickstartView(
      { hostId: "host_studio", displayName: "Studio Mac" },
      fakeRequestHostJson
    )
    expect(view.recommendedPackName).toBe("PQ4A 1224")
    expect(view.netDownloadGiB).toBe(7)
    expect(view.reusableSavedGiB).toBe(1)
    expect(view.jobStage).toBe("models")
    expect(view.jobPercent).toBe(42)

    const started = await triggerRemoteHostQuickstart("host_studio", "pq4a-1224-zeratul-3tier", fakeRequestHostJson)
    expect(started.ok).toBe(true)
    expect(started.jobId).toBe("job_77")

    const paused = await controlRemoteHostQuickstartJob("host_studio", "job_77", "pause", fakeRequestHostJson)
    expect(paused.ok).toBe(true)

    const resumed = await controlRemoteHostQuickstartJob("host_studio", "job_77", "resume", fakeRequestHostJson)
    expect(resumed.ok).toBe(true)

    const ejected = await ejectRemoteHostModel("host_studio", fakeRequestHostJson)
    expect(ejected.ok).toBe(true)

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /api/setup/status",
      "GET /api/local-models/jobs",
      "POST /api/local-models/quickstart",
      "POST /api/local-models/jobs/job_77/pause",
      "POST /api/local-models/jobs/job_77/resume",
      "POST /api/local-models/eject"
    ])
  })

  it("enforces <=45% Jetsam cap, <=150ms willResignActive GPU drain, Wi-Fi guard, and airplane-mode S1+S1.5+S2 readiness", () => {
    // 1. Cellular without override is blocked
    const cellBlocked = evaluateOfflineOnDeviceReadiness({
      network: "cellular",
      allowCellularOverride: false,
      installed: false,
      freeDiskBytes: 8_589_934_592,
      availableJetsamBytes: 2_684_354_560,
      workingSetBytes: 2_147_483_648,
      requestedBgDrainMs: 400
    })
    expect(cellBlocked.state).toBe("cellular_blocked")
    expect(cellBlocked.downloadAdmitted).toBe(false)
    expect(cellBlocked.clampedBgDrainMs).toBe(150)

    // 2. Low Jetsam (< 45% - 256 MiB reserve) fails closed
    const lowRam = evaluateOfflineOnDeviceReadiness({
      network: "wifi",
      installed: true,
      freeDiskBytes: 8_589_934_592,
      availableJetsamBytes: 900_000_000,
      workingSetBytes: 900_000_000
    })
    expect(lowRam.state).toBe("headroom_blocked")
    expect(lowRam.jetsamAdmitted).toBe(false)

    // 3. Installed pack runs S1 + S1.5 + S2 in airplane mode with 0 network calls
    const airplaneReady = evaluateOfflineOnDeviceReadiness({
      network: "airplane",
      installed: true,
      freeDiskBytes: 8_589_934_592,
      availableJetsamBytes: 2_684_354_560,
      workingSetBytes: 2_147_483_648,
      requestedBgDrainMs: 85
    })
    expect(airplaneReady.state).toBe("offline_ready")
    expect(airplaneReady.tier).toBe("LocalOnDevice")
    expect(airplaneReady.jetsamAdmitted).toBe(true)
    expect(airplaneReady.clampedBgDrainMs).toBe(85)
    expect(airplaneReady.networkCallsRequired).toBe(0)
  })

  it("renders consent prompts for all 5 opt-in capability-granted OS hardware tools", async () => {
    const tools: ReadonlyArray<MobileClientMcpTool> = [
      "mobile.calendar",
      "mobile.reminders",
      "mobile.contacts",
      "mobile.location",
      "mobile.timers"
    ]
    for (const toolName of tools) {
      const TestConsent = Html.component({
        name: "TestConsent",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Struct({})
      }).make({
        init: ($) => $.set({}),
        update: {},
        view: (h) =>
          renderClientMcpConsentSheet(h, {
            prompt: {
              callId: "call_1",
              hostId: "host_studio",
              sessionID: "ses_1",
              toolName,
              args: { query: "Alice", title: "Standup", durationSec: 300 },
              expiresAtMs: Date.now() + 30_000
            },
            onApprove: () => ({}),
            onDeny: () => ({})
          })
      })
      const { html } = await Effect.runPromise(HtmlServer.renderToHtml(TestConsent, {}))
      expect(html).toContain("Device access")
      expect(html).toContain("Allow once")
    }
  })

  it("lands unpaired first-run PsionicMobileApp on the 3-Path Coalesce Setup Sheet and dispatches all 5 opt-in MCP capabilities without touching capturePhoto", async () => {
    expect(ALL_MOBILE_CLIENT_MCP_TOOLS).toHaveLength(8)

    // 1. Live unpaired first-run boot (no presetModel) renders the 3-Path Coalesce Setup Sheet
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
        yield* play
          .expect(Locator.testId("pairing-gate"))
          .toHaveAttribute("data-coalesce-onboarding", "pair")
        yield* play.expect(Locator.testId("pm-onboarding-path-switcher")).toHaveText(/Cloud/)
        yield* play.expect(Locator.testId("pm-onboarding-path-switcher")).toHaveText(/Computer/)
        yield* play.expect(Locator.testId("pm-onboarding-path-switcher")).toHaveText(/Offline/)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )

    // 2. All 5 opt-in SSE frames parse cleanly and confirmCall dispatches personalCapability (0 capturePhoto calls!)
    let capturePhotoCalls = 0
    const invokedCapabilities: Array<string> = []
    const settledReplies: Array<{ callId: string; approved: boolean; result?: unknown }> = []

    const coordinator = new MobileClientMcpConsentCoordinator({
      capturePhoto: async () => {
        capturePhotoCalls += 1
        return { attachments: [] }
      },
      invokeRpc: async (method, params) => {
        if (method === "device.haptic" && params?.personalCapability) {
          invokedCapabilities.push(params.personalCapability)
          return {
            ok: true,
            personalCapabilityResult: {
              capability: params.personalCapability,
              action: params.personalAction ?? "default",
              source: "browser_fallback"
            }
          }
        }
        return { ok: true }
      },
      postReply: async (reply) => {
        settledReplies.push({
          callId: reply.callId,
          approved: reply.approved,
          ...(reply.result !== undefined ? { result: reply.result } : {})
        })
        return { status: 200 }
      }
    })

    const optInCases: ReadonlyArray<{
      readonly toolName: MobileClientMcpTool
      readonly args: Record<string, unknown>
      readonly expectedCap: string
    }> = [
      { toolName: "mobile.calendar", args: { action: "list" }, expectedCap: "calendar" },
      {
        toolName: "mobile.reminders",
        args: { action: "create", title: "Ship Gate 2" },
        expectedCap: "reminders"
      },
      { toolName: "mobile.contacts", args: { query: "Alice" }, expectedCap: "contacts" },
      { toolName: "mobile.location", args: { accuracy: "coarse" }, expectedCap: "location" },
      {
        toolName: "mobile.timers",
        args: { action: "set", durationSec: 120, label: "Build" },
        expectedCap: "timers"
      }
    ]

    for (let i = 0; i < optInCases.length; i++) {
      const c = optInCases[i]!
      const callId = `cmcp_opt_${i + 1}`
      const sseFrame = {
        streamId: "sse_opt_1",
        hostId: "host_studio",
        kind: "event" as const,
        eventType: "client_mcp.request",
        data: JSON.stringify({
          type: "client_mcp.request",
          data: {
            callId,
            sessionID: "ses_opt_1",
            toolName: c.toolName,
            args: c.args,
            expiresAtMs: Date.now() + 60_000
          }
        })
      }
      const parsed = parseClientMcpSseFrame(sseFrame)
      expect(parsed?.kind).toBe("request")
      const queued = coordinator.ingestSseFrame(sseFrame)
      expect(queued?.toolName).toBe(c.toolName)

      const confirmed = await coordinator.confirmCall(callId)
      expect(confirmed.ok).toBe(true)
    }

    expect(capturePhotoCalls).toBe(0)
    expect(invokedCapabilities).toEqual(["calendar", "reminders", "contacts", "location", "timers"])
    expect(settledReplies.every((r) => r.approved)).toBe(true)
  })
})
