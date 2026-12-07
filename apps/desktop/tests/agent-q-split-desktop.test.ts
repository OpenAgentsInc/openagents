import { describe, expect, it, vi } from "vitest"
import { createDesktopSidecarMutualExclusion } from "../src/main/desktopRuntime.ts"
import { AgentQSplitRouter } from "../src/main/psionic/agentQSplitRouter.ts"
import { Qwen4TelemetryHub } from "../src/main/psionic/qwen4-telemetry-hub.ts"
import { DEFAULT_DESKTOP_PREFS, type DesktopPrefs } from "../src/main/storage.ts"

describe("Desktop Wave S2: Agent Q Split Router, Sidecar Mutex Bypass & Remote Telemetry (#14391)", () => {
  it("bypasses local Qwen4 sidecar boot without stopping other sidecars when remote inference is active", async () => {
    const stopInkling = vi.fn(async () => undefined)
    const disposeErgo = vi.fn(async () => undefined)
    const ensureQwen4 = vi.fn(async () => "http://127.0.0.1:8093/v1")
    const restartQwen4 = vi.fn(async () => "http://127.0.0.1:8093/v1")

    const mutex = createDesktopSidecarMutualExclusion({
      psionic: { stopServer: stopInkling },
      localModels: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:8090/v1",
        restartServerBaseUrl: async () => "http://127.0.0.1:8090/v1"
      },
      ergoLocal: {
        ensureServerBaseUrl: async () => "http://127.0.0.1:8092/v1",
        restartServerBaseUrl: async () => "http://127.0.0.1:8092/v1",
        dispose: disposeErgo
      },
      qwen4Local: {
        ensureServerBaseUrl: ensureQwen4,
        restartServerBaseUrl: restartQwen4,
        dispose: async () => undefined
      },
      isRemoteQwen4Active: () => true
    })

    await expect(mutex.ensureQwen4ServerBaseUrl()).rejects.toThrow(/remote Tailscale/i)
    await expect(mutex.restartQwen4Server()).rejects.toThrow(/remote Tailscale/i)
    expect(ensureQwen4).not.toHaveBeenCalled()
    expect(restartQwen4).not.toHaveBeenCalled()
    expect(stopInkling).not.toHaveBeenCalled()
    expect(disposeErgo).not.toHaveBeenCalled()
  })

  it("resolves remote Tailscale peer routes in AgentQSplitRouter and projects remote telemetry into Qwen4TelemetryHub", async () => {
    let prefs: DesktopPrefs = {
      ...DEFAULT_DESKTOP_PREFS,
      selectedModel: "agent-q/agent-q",
      agentQInferenceTarget: "coderos-4080",
      agentQExecutionTarget: "local"
    }

    const tailscaleJson = JSON.stringify({
      Self: { HostName: "mac", OS: "macOS", UserID: 77, Online: true, TailscaleIPs: ["100.127.107.31"] },
      Peer: {
        p1: {
          HostName: "coderos-4080",
          OS: "linux",
          UserID: 77,
          Online: true,
          CurAddr: "10.0.0.5:41641",
          TailscaleIPs: ["100.74.238.61"]
        }
      }
    })

    const fetchMock = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "http://100.74.238.61:47110/v1/infer/info") {
        return new Response(
          JSON.stringify({
            schema: "openagents.host.infer-gateway.v1",
            protocolVersion: 1,
            hostId: "a".repeat(64),
            label: "coderos-4080",
            enabled: true,
            state: "ready",
            backend: "cuda",
            gpuName: "NVIDIA GeForce RTX 4080",
            vramTotalGb: 16,
            vramFreeGb: 3.0,
            activeModelId: "qwen4-35b-a3b",
            queueDepth: 0,
            models: [
              {
                id: "qwen4-35b-a3b",
                displayName: "Qwen4 35B-A3B",
                contextTokens: 262144,
                mtpReady: true,
                visionReady: false,
                measuredTokPerSec: 95.4
              }
            ],
            updatedAtMs: Date.now()
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "http://100.74.238.61:47110/v1/infer/grant") {
        return new Response(
          JSON.stringify({
            ok: true,
            hostId: "a".repeat(64),
            grantId: "b".repeat(64),
            epoch: 1,
            expiresAtMs: Date.now() + 86_400_000,
            rights: ["infer"],
            grantSecretHex: "c".repeat(64)
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch

    const router = new AgentQSplitRouter({
      getPrefs: () => prefs,
      getActiveCwd: () => "/tmp/my-local-repo",
      stateDir: null,
      fetchImpl: fetchMock,
      runTailscaleStatusJson: async () => tailscaleJson
    })

    expect(router.isRemoteInferenceActive()).toBe(true)
    const route = await router.resolveInferenceRoute("ses_test_1")
    expect(route).not.toBeNull()
    expect(route!.kind).toBe("remote_tailnet")
    expect(route!.hostLabel).toBe("coderos-4080")
    expect(route!.baseUrl).toBe("http://100.74.238.61:47110")
    expect(route!.backend).toBe("cuda")
    expect(route!.gpuName).toBe("NVIDIA GeForce RTX 4080")

    // Verify per-session override back to local
    router.setSessionInferenceTarget("ses_local_override", "local")
    expect(router.isRemoteInferenceActive("ses_local_override")).toBe(false)
    expect(await router.resolveInferenceRoute("ses_local_override")).toBeNull()

    // Verify Qwen4TelemetryHub projects remote inference route into live telemetry frame
    const hub = new Qwen4TelemetryHub({
      getSelectedModel: () => "agent-q/agent-q",
      psionic: {
        getLastHardwareReport: () => null,
        getCatalog: () => []
      } as never,
      qwen4Local: {
        getServerSnapshot: () => ({
          state: "stopped",
          port: null,
          baseUrl: null,
          pid: null,
          ctx: 262144,
          mtpActive: true,
          visionReady: false,
          startupStatus: null
        }),
        getEffectiveContextTokens: () => 262144,
        getSelectedVariantId: () => "qwen4-35b-a3b-q4_k_m",
        resolvePaths: () => ({ backend: "metal" }),
        isMtpActive: () => true,
        isVisionReady: () => false
      } as never,
      pushFrame: () => undefined
    })

    hub.setRemoteInferenceRoute({
      location: "remote_tailnet",
      hostId: "a".repeat(64),
      hostLabel: "coderos-4080",
      backend: "cuda",
      gpuName: "NVIDIA GeForce RTX 4080",
      rttMs: 2.1,
      queuePosition: 0,
      executionHostLabel: "This Computer"
    })
    const frame = hub.getLatestFrame()
    expect(frame).not.toBeNull()
    expect(frame!.inferenceLocation).toBe("remote_tailnet")
    expect(frame!.inferenceHostLabel).toBe("coderos-4080")
    expect(frame!.inferenceBackend).toBe("cuda")
    expect(frame!.inferenceGpuName).toBe("NVIDIA GeForce RTX 4080")
    expect(frame!.networkRttMs).toBe(2.1)
    expect(frame!.executionHostLabel).toBe("This Computer")
    expect(frame!.hardware.backend).toBe("cuda")
    expect(frame!.hardware.deviceName).toBe("NVIDIA GeForce RTX 4080")

    prefs = { ...prefs, agentQInferenceTarget: "local" }
    expect(router.isRemoteInferenceActive()).toBe(false)
  })

  it("projects cloud_e2ee_tunnel + zdr telemetry in Qwen4TelemetryHub and manages Tier-4 cloud tunnel lifecycle in AgentQSplitRouter (#14412)", () => {
    const telemetryEvents: Array<unknown> = []
    const router = new AgentQSplitRouter({
      getPrefs: () => ({
        ...DEFAULT_DESKTOP_PREFS,
        selectedModel: "agent-q/agent-q",
        agentQInferenceTarget: "local",
        agentQExecutionTarget: "local"
      }),
      getActiveCwd: () => "/tmp/local-repo",
      stateDir: null,
      onRouteTelemetry: (ev) => telemetryEvents.push(ev)
    })
    expect(router.getActiveCloudSummary()).toBeNull()
    expect(router.disconnectCloudGpu()).toBe(false)

    const hub = new Qwen4TelemetryHub({
      getSelectedModel: () => "agent-q/agent-q",
      psionic: { getLastHardwareReport: () => null, getCatalog: () => [] } as never,
      qwen4Local: {
        getServerSnapshot: () => ({
          state: "stopped",
          port: null,
          baseUrl: null,
          pid: null,
          ctx: 262144,
          mtpActive: true,
          visionReady: false,
          startupStatus: null
        }),
        getEffectiveContextTokens: () => 262144,
        getSelectedVariantId: () => "qwen4-35b-a3b-q4_k_m",
        resolvePaths: () => ({ backend: "metal" }),
        isMtpActive: () => true,
        isVisionReady: () => false
      } as never,
      pushFrame: () => undefined
    })

    hub.setRemoteInferenceRoute({
      location: "cloud_e2ee_tunnel",
      hostId: "d".repeat(64),
      hostLabel: "gcp-pro6000-spot",
      backend: "cuda",
      gpuName: "NVIDIA RTX PRO 6000 Blackwell",
      zdr: true,
      attestationKind: "none",
      executionHostLabel: "This Computer"
    })
    const frame = hub.getLatestFrame()
    expect(frame).not.toBeNull()
    expect(frame!.inferenceLocation).toBe("cloud_e2ee_tunnel")
    expect(frame!.inferenceZdr).toBe(true)
    expect(frame!.inferenceGpuName).toBe("NVIDIA RTX PRO 6000 Blackwell")
    expect(frame!.hardware.backend).toBe("cuda")
    expect(telemetryEvents).toHaveLength(0)
  })
})
