// Firm reason: 6 (Unit tests for DesktopHostSwarmSync projection, path/secret stripping, ~3s debounce, and Convex heartbeat/register lifecycle #14372).
import { describe, expect, it, vi } from "vitest"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import {
  DesktopHostSwarmSync,
  projectLocalModelToDesktopSwarmSummary
} from "./desktopHostSwarmSync.ts"

function makeBaseSnapshot(overrides?: Partial<LocalModelSnapshot>): LocalModelSnapshot {
  return {
    hardware: {
      probed: true,
      supported: true,
      verdict: "LM_HW_OK",
      reason: "Supported",
      backend: "metal",
      deviceName: "Apple M5 Max",
      unifiedMemory: true,
      systemRamGB: 128,
      gpuVramTotalGB: 128,
      appleFamily: 9,
      smMajor: 0,
      smMinor: 0,
      recommendedCtx: 262144,
      recommendedVariantId: "qwen4-35b-a3b-q4km",
      freeDiskBytes: 500_000_000_000,
      binaryAvailable: true,
      probeError: null
    },
    activeVariantId: "qwen4-35b-a3b-q4km",
    selectedVariantId: "qwen4-35b-a3b-q4km",
    contextTokens: 32768,
    effectiveContextTokens: 32768,
    reasoningEffort: "medium",
    prewarm: true,
    variants: [
      {
        id: "qwen4-35b-a3b-q4km",
        name: "Qwen 4 35B-A3B (Q4_K_M)",
        shortLabel: "Q4_K_M",
        quantization: "Q4_K_M",
        fileName: "Qwen4-35B-A3B-Q4_K_M.gguf",
        expectedBytes: 21_474_836_480,
        minRamGB: 32,
        minVramGB: 24,
        isCustom: false,
        baseVariantId: null,
        requiresHFToken: false,
        overlayKind: null,
        state: "ready",
        installed: true,
        supportedOnHardware: true,
        hardwareReason: "Supported",
        downloadedBytes: 21_474_836_480,
        totalBytes: 21_474_836_480,
        verifyPct: 100,
        error: null
      }
    ],
    download: {
      active: false,
      variantId: null,
      phase: "idle",
      downloadedBytes: 0,
      totalBytes: 0,
      pct: 0,
      bytesPerSec: 0,
      etaSeconds: null,
      verifyPct: 0
    },
    verifyPct: 100,
    dspark: {
      enabled: false,
      installed: false,
      active: false,
      state: "not_installed",
      fileName: "dspark.gguf",
      expectedBytes: 0,
      downloadedBytes: 0,
      verifyPct: 0,
      sha256: "",
      description: "",
      error: null
    },
    server: {
      state: "idle",
      port: null,
      baseUrl: null,
      engine: null,
      ctx: null,
      modelId: null,
      modelFile: null,
      loraFile: "",
      dsparkActive: false,
      error: null
    },
    telemetry: null,
    logPath: "/Users/alice/.openagents/logs/psionic.log",
    modelsRootDir: "/Users/alice/.openagents/models",
    hfTokenConfigured: false,
    swarmSeeding: {
      enabled: true,
      pausedOnBattery: false,
      pausedAll: false,
      activeTorrents: 2,
      connectedPeers: 9,
      lanPeers: 2,
      uploadBytesPerSec: 8_388_608,
      downloadBytesPerSec: 41_943_040,
      uploadedBytesTotal: 536_870_912,
      maxUploadMbps: 50,
      maxDownloadMbps: 0,
      hfFirst: false,
      piratefaceKeyConfigured: true,
      binaryAvailable: true,
      listenPort: 51413,
      discovery: {
        lsdEnabled: true,
        lsdPort: 6771,
        lsdAnnounces: 8,
        lsdPeerHits: 2,
        dhtEnabled: true,
        dhtStatus: "ready",
        dhtNodes: 164,
        dhtPeerHits: 7
      },
      trackers: [
        {
          url: "https://pirateface.io:6970/<redacted>/announce",
          tier: 0,
          protocol: "https",
          status: "ok",
          seeders: 18,
          leechers: 3,
          completed: 90,
          intervalSec: 900,
          lastAnnounceMs: 1_765_000_000_000,
          nextAnnounceMs: 1_765_000_900_000
        },
        {
          url: "udp://tracker.opentrackr.org:1337/announce",
          tier: 1,
          protocol: "udp",
          status: "error",
          seeders: 0,
          leechers: 0,
          completed: 0,
          intervalSec: 1800,
          lastAnnounceMs: 1_765_000_000_000,
          nextAnnounceMs: 1_765_001_800_000
        }
      ],
      torrents: [
        {
          id: "c".repeat(64),
          displayName: "/Users/alice/.openagents/models/Qwen4-35B-A3B-Q4_K_M.gguf",
          filePath: "/Users/alice/.openagents/models/Qwen4-35B-A3B-Q4_K_M.gguf",
          edition: "v2",
          totalBytes: 21_474_836_480,
          verifiedBytes: 21_474_836_480,
          pieceLength: 4_194_304,
          pieceCount: 5120,
          bitfieldHex: "ffff",
          activePieces: [],
          headerGate: "admitted",
          state: "seeding",
          downloadBytesPerSec: 0,
          uploadBytesPerSec: 8_388_608,
          uploadedBytes: 536_870_912,
          swarmBytes: 21_474_836_480,
          hfBytes: 0,
          lanBytes: 0,
          piecesRoot: "d".repeat(64),
          btih: "",
          btmh: "c".repeat(64),
          sha256: "a".repeat(64),
          magnet: "magnet:?xt=urn:btmh:1220" + "c".repeat(64) + "&tr=https://pirateface.io:6970/pfct_secret999/announce",
          seeders: 18,
          leechers: 3,
          connectedPeers: 6,
          lanPeers: 1,
          error: "",
          files: []
        },
        {
          id: "/Users/alice/Downloads/pfct_leak123/Inkling-2-Mini-Q4_K_M.gguf",
          displayName: "/Users/alice/Downloads/pfct_leak123/Inkling-2-Mini-Q4_K_M.gguf",
          filePath: "/Users/alice/Downloads/pfct_leak123/Inkling-2-Mini-Q4_K_M.gguf",
          edition: "hybrid",
          totalBytes: 4_294_967_296,
          verifiedBytes: 2_147_483_648,
          pieceLength: 2_097_152,
          pieceCount: 2048,
          bitfieldHex: "ff00",
          activePieces: [],
          headerGate: "admitted",
          state: "downloading",
          downloadBytesPerSec: 41_943_040,
          uploadBytesPerSec: 0,
          uploadedBytes: 0,
          swarmBytes: 1_500_000_000,
          hfBytes: 647_483_648,
          lanBytes: 0,
          piecesRoot: "e".repeat(64),
          btih: "f".repeat(40),
          btmh: "",
          sha256: "",
          magnet: "",
          seeders: 12,
          leechers: 4,
          connectedPeers: 3,
          lanPeers: 1,
          error: "",
          files: []
        }
      ],
      peers: []
    },
    ...overrides
  }
}

describe("DesktopHostSwarmSync", () => {
  it("projects sanitized swarmSummary with basename-only display names, active downloads sorted first, and zero paths/URLs/pfct tokens", () => {
    const snap = makeBaseSnapshot()
    const summary = projectLocalModelToDesktopSwarmSummary(snap, 1_765_000_123_000)

    expect(summary.enabled).toBe(true)
    expect(summary.downloadingCount).toBe(1)
    expect(summary.seedingCount).toBe(1)
    expect(summary.trackersOk).toBe(1)
    expect(summary.trackersTotal).toBe(2)
    expect(summary.dhtNodes).toBe(164)
    expect(summary.lsdPeerHits).toBe(2)
    expect(summary.torrents).toHaveLength(2)

    // Active download sorted first
    expect(summary.torrents[0]?.displayName).toBe("Inkling-2-Mini-Q4_K_M.gguf")
    expect(summary.torrents[0]?.sourceMix).toBe("swarm+hf")
    expect(summary.torrents[0]?.merkleVerified).toBe(false)

    // Seeding model second
    expect(summary.torrents[1]?.displayName).toBe("Qwen4-35B-A3B-Q4_K_M.gguf")
    expect(summary.torrents[1]?.sourceMix).toBe("swarm")
    expect(summary.torrents[1]?.merkleVerified).toBe(true)

    const json = JSON.stringify(summary)
    expect(json).not.toContain("/Users/")
    expect(json).not.toContain("pfct_")
    expect(json).not.toContain("pirateface.io")
    expect(json).not.toContain(":6970")
  })

  it("registers on not_found and debounces rapid swarm progress updates (~3s) onto desktop:heartbeatHost", async () => {
    vi.useFakeTimers()
    try {
      let currentSnap = makeBaseSnapshot()
      const calls: Array<{ readonly path: string; readonly args: Record<string, unknown> }> = []
      let registered = false
      const sessionListeners = new Set<(s: { accountId: string; email: string; label: string } | null) => void>()
      let currentSession: { accountId: string; email: string; label: string } | null = {
        accountId: "acct_1",
        email: "chris@openagents.com",
        label: "Chris"
      }

      const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          path: string
          args: Record<string, unknown>
        }
        calls.push(body)
        if (body.path === "desktop:heartbeatHost" && !registered) {
          return new Response(
            JSON.stringify({
              status: "error",
              errorMessage: "Desktop host is not registered.",
              errorData: { _tag: "DesktopRefusalError", code: "not_found" }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (body.path === "desktop:registerHost") {
          registered = true
        }
        return new Response(
          JSON.stringify({ status: "success", value: { epoch: 1 } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      })

      const sync = new DesktopHostSwarmSync({
        enabled: true,
        hostId: "host-macbook-m5max-test01",
        hostLabel: "MacBook M5 Max",
        hostname: "macbook-m5",
        platform: "darwin",
        arch: "arm64",
        debounceMs: 3_000,
        heartbeatIntervalMs: 30_000,
        fetchImpl: fetchMock as unknown as typeof fetch,
        isLocalOnlyMode: () => false,
        getAppVersion: () => "1.0.0-rc9",
        getSnapshot: () => currentSnap,
        authManager: {
          get currentSession() {
            return currentSession
          },
          getSyncToken: async () => ({
            ok: true,
            token: "sync_jwt_tok",
            expiresAtMs: Date.now() + 600_000,
            accountId: "acct_1",
            convexUrl: "https://convex.openagents.com"
          }),
          onSessionChange: (cb) => {
            sessionListeners.add(cb)
            return () => sessionListeners.delete(cb)
          }
        }
      })

      sync.start()
      await vi.advanceTimersByTimeAsync(10)

      // Initial sync tried heartbeatHost -> got not_found -> called registerHost with workspaceRoots: []
      expect(calls.map((c) => c.path)).toEqual([
        "desktop:heartbeatHost",
        "desktop:registerHost"
      ])
      expect(calls[1]?.args["workspaceRoots"]).toEqual([])
      expect(calls[1]?.args["swarmSummary"]).toBeDefined()

      // Simulate 5 rapid progress updates within 1.5s — must coalesce into 1 debounced heartbeat after 3s
      for (let step = 1; step <= 5; step++) {
        currentSnap = makeBaseSnapshot({
          swarmSeeding: {
            ...currentSnap.swarmSeeding!,
            downloadBytesPerSec: 40_000_000 + step * 1_000_000
          }
        })
        sync.notifySwarmChanged()
        await vi.advanceTimersByTimeAsync(250)
      }
      expect(calls).toHaveLength(2)

      await vi.advanceTimersByTimeAsync(3_100)
      expect(calls).toHaveLength(3)
      expect(calls[2]?.path).toBe("desktop:heartbeatHost")

      // Sign out stops further heartbeats
      currentSession = null
      for (const cb of sessionListeners) cb(null)
      await vi.advanceTimersByTimeAsync(35_000)
      expect(calls).toHaveLength(3)

      sync.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
