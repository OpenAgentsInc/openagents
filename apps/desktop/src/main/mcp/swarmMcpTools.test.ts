// Firm reason: 6 (Desktop integration tests verifying createDesktopHostControlBackend routes all 9 Swarm MCP tools to localModelController and redacts passkeys/tokens).
import { describe, expect, it, vi } from "vitest"
import { dispatchHostControlMcpTool } from "@openagentsinc/agent"
import type { LocalModelSnapshot } from "@openagentsinc/shared/electron-bridge.ts"
import {
  createDesktopHostControlBackend,
  type DesktopSwarmLocalModelAdapter
} from "./desktopHostControlBackend.ts"

function makeFakeSnapshot(): LocalModelSnapshot {
  return {
    swarmSeeding: {
      enabled: true,
      pausedOnBattery: false,
      pausedAll: false,
      activeTorrents: 1,
      connectedPeers: 2,
      lanPeers: 1,
      listenPort: 6881,
      downloadBytesPerSec: 1_500_000,
      uploadBytesPerSec: 500_000,
      uploadedBytesTotal: 12_000_000,
      maxUploadMbps: 25,
      maxDownloadMbps: 100,
      hfFirst: false,
      piratefaceKeyConfigured: true,
      binaryAvailable: true,
      discovery: {
        lsdEnabled: true,
        lsdPort: 6771,
        lsdAnnounces: 4,
        lsdPeerHits: 1,
        dhtEnabled: true,
        dhtStatus: "ready",
        dhtNodes: 128,
        dhtPeerHits: 3,
        natMapped: true,
        natProtocol: "natpmp",
        externalPort: 6881,
        utpEnabled: true,
        holepunchAttempts: 2,
        holepunchHits: 1
      },
      trackers: [
        {
          url: "https://tracker.pirateface.co:6970/secret_tracker_passkey_42/announce?k=1",
          tier: 0,
          protocol: "https",
          status: "ok",
          seeders: 10,
          leechers: 2,
          completed: 50,
          intervalSec: 1800,
          lastAnnounceMs: 1_000,
          nextAnnounceMs: 2_000
        }
      ],
      torrents: [
        {
          id: "tor_qwen3",
          displayName: "Qwen3-8B-Q4_K_M.gguf",
          filePath: "/Users/test/.openagents/models/Qwen3-8B-Q4_K_M.gguf",
          edition: "v2",
          totalBytes: 5_000_000_000,
          verifiedBytes: 5_000_000_000,
          pieceLength: 4_194_304,
          pieceCount: 1193,
          bitfieldHex: "ff",
          activePieces: [],
          headerGate: "admitted",
          state: "seeding",
          downloadBytesPerSec: 0,
          uploadBytesPerSec: 500_000,
          uploadedBytes: 12_000_000,
          swarmBytes: 5_000_000_000,
          hfBytes: 0,
          lanBytes: 0,
          piecesRoot: "1".repeat(64),
          btih: "2".repeat(40),
          btmh: "3".repeat(64),
          sha256: "4".repeat(64),
          magnet:
            "magnet:?xt=urn:btmh:1220" +
            "3".repeat(64) +
            "&tr=https://tracker.pirateface.co:6970/pfct_magnet_secret_99/announce",
          seeders: 10,
          leechers: 2,
          connectedPeers: 2,
          lanPeers: 1,
          error: "",
          files: [
            {
              path: "/Users/test/.openagents/models/Qwen3-8B-Q4_K_M.gguf",
              relativePath: "Qwen3-8B-Q4_K_M.gguf",
              bytes: 5_000_000_000,
              sha256: "4".repeat(64),
              piecesRoot: "1".repeat(64),
              verified: true
            }
          ]
        }
      ],
      peers: [
        {
          id: "peer_1",
          torrentId: "tor_qwen3",
          endpoint: "192.168.1.44:6881",
          isLan: true,
          client: "openagents-swarm/1.0",
          protocol: "utp+mse",
          amChoking: false,
          amInterested: false,
          peerChoking: false,
          peerInterested: true,
          pipelineDepth: 16,
          downloadBytesPerSec: 0,
          uploadBytesPerSec: 500_000,
          downloadedBytes: 0,
          uploadedBytes: 12_000_000
        }
      ]
    }
  } as unknown as LocalModelSnapshot
}

function makeBackendWithLocalModels(localModels: DesktopSwarmLocalModelAdapter) {
  return createDesktopHostControlBackend({
    getActiveCwd: () => "/tmp",
    getRecentCwds: () => [],
    authManager: { currentSession: null } as never,
    mcpStore: {} as never,
    windowBus: { primaryWindow: () => null, pushIdeEventToWeb: () => {} } as never,
    getNotificationsEnabled: () => false,
    getEngine: () => null,
    antigravityDelegate: { getStatus: () => ({ availableModels: [] }) } as never,
    claudeDelegate: {} as never,
    localModels
  })
}

describe("Desktop Host-Control Swarm MCP Tools integration", () => {
  it("routes all 9 Swarm MCP tools to localModelController and redacts :6970/<passkey> and pfct_* tokens", async () => {
    const snap = makeFakeSnapshot()
    const invokeCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    const handleInvoke = vi.fn(async (method: string, params: Record<string, unknown>) => {
      invokeCalls.push({ method, params })
      switch (method) {
        case "localModelSwarmSearch":
          return {
            ok: true,
            query: params["query"],
            onlineOutcome: "ok",
            offlineEntries: 12,
            results: [
              {
                repoId: "Qwen/Qwen3-8B-GGUF",
                sizeLabel: "4.9 GB",
                seeders: 10,
                btih: "2".repeat(40),
                btmh: "3".repeat(64),
                magnet:
                  "magnet:?xt=urn:btmh:1220aaa&tr=https://pirateface.io:6970/search_passkey_77/announce",
                webseed: "https://huggingface.co/Qwen/Qwen3-8B-GGUF",
                commit: "main",
                source: "pirateface"
              }
            ]
          }
        case "localModelSwarmRepoInfo":
          return {
            ok: true,
            repoId: params["repoId"],
            revision: "main",
            btih: "2".repeat(40),
            magnet:
              "magnet:?xt=urn:btmh:1220bbb&tr=https://pirateface.io:6970/repo_passkey_88/announce",
            webseed: "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
            torrent: "https://pirateface.io/t/qwen3.torrent",
            seeders: 10,
            leechers: 2,
            files: [{ path: "Qwen3-8B-Q4_K_M.gguf", sha256: "e".repeat(64) }]
          }
        case "localModelSwarmAddTransfer":
          return {
            ok: true,
            transferId: "dl_1",
            displayName: "Qwen3-8B-Q4_K_M.gguf",
            destPath: "/Users/test/.openagents/models/Qwen3-8B-Q4_K_M.gguf",
            note: "auth pfct_transfer_secret_token",
            snapshot: snap
          }
        case "localModelSwarmAction":
          return {
            ok: true,
            action: params["action"],
            snapshot: snap
          }
        case "localModelSetSwarmConfig":
          return {
            ok: true,
            snapshot: {
              ...snap,
              swarmSeeding: {
                ...snap.swarmSeeding!,
                enabled: params["seedEnabled"] === true,
                maxUploadMbps: Number(params["maxUploadMbps"] ?? 25),
                maxDownloadMbps: Number(params["maxDownloadMbps"] ?? 100),
                hfFirst: params["hfFirst"] === true
              }
            }
          }
        case "localModelSwarmSubmit":
          return {
            ok: true,
            dryRun: params["dryRun"] !== false,
            submitted: params["dryRun"] === false,
            listingStatus: params["dryRun"] === false ? "published" : "dry_run",
            repo: params["repoId"],
            torrentPath: "/tmp/out.torrent",
            torrentBytes: 4096,
            totalBytes: 5_000_000_000,
            pieceLength: 4_194_304,
            btih: "2".repeat(40),
            btmh: "3".repeat(64),
            files: [],
            error: "header Bearer pfct_publish_secret_token",
            snapshot: snap
          }
        case "localModelSwarmPiratefacePyramid":
          return {
            ok: true,
            view: {
              totalTorrents: 1234,
              totalSeeders: 5678,
              categories: [{ name: "GGUF", count: 900 }],
              debug: "http://tracker.pirateface.co:6970/pyramid_passkey_11/scrape"
            }
          }
        default:
          return null
      }
    })

    const backend = makeBackendWithLocalModels({
      buildSnapshot: () => snap,
      handleInvoke
    })

    // 1. SwarmStatus
    const statusRes = (await dispatchHostControlMcpTool(backend, "SwarmStatus", {}, "/tmp")) as Record<
      string,
      unknown
    >
    expect(statusRes["ok"]).toBe(true)
    expect(statusRes["activeTorrents"]).toBe(1)
    expect((statusRes["discovery"] as Record<string, unknown>)["natMapped"]).toBe(true)
    expect((statusRes["discovery"] as Record<string, unknown>)["utpEnabled"]).toBe(true)
    expect((statusRes["trackers"] as Array<{ url: string }>)[0]?.url).toBe(
      "https://tracker.pirateface.co:6970/<redacted>/announce"
    )
    expect(JSON.stringify(statusRes)).not.toContain("secret_tracker_passkey_42")
    expect(JSON.stringify(statusRes)).not.toContain("pfct_")

    // SwarmStatus with includePeers=false, includeTorrents=false
    const compactStatus = (await dispatchHostControlMcpTool(
      backend,
      "SwarmStatus",
      { includePeers: false, includeTorrents: false },
      "/tmp"
    )) as Record<string, unknown>
    expect(compactStatus["peers"]).toBeUndefined()
    expect(compactStatus["torrents"]).toBeUndefined()

    // 2. SwarmInspectTorrent
    const inspectRes = (await dispatchHostControlMcpTool(
      backend,
      "SwarmInspectTorrent",
      { query: "Qwen3-8B" },
      "/tmp"
    )) as Record<string, unknown>
    expect(inspectRes["ok"]).toBe(true)
    expect(inspectRes["found"]).toBe(true)
    expect((inspectRes["peers"] as Array<unknown>).length).toBe(1)
    expect(JSON.stringify(inspectRes)).not.toContain("pfct_")
    expect(JSON.stringify(inspectRes)).toContain(":6970/<redacted>/announce")

    const missingRes = (await dispatchHostControlMcpTool(
      backend,
      "SwarmInspectTorrent",
      { query: "nonexistent-model" },
      "/tmp"
    )) as Record<string, unknown>
    expect(missingRes["ok"]).toBe(false)
    expect(missingRes["found"]).toBe(false)

    // 3. SwarmSearchPirateFace
    const searchRes = await dispatchHostControlMcpTool(
      backend,
      "SwarmSearchPirateFace",
      { query: "qwen3", offline: false },
      "/tmp"
    )
    expect(invokeCalls.at(-1)).toEqual({
      method: "localModelSwarmSearch",
      params: { query: "qwen3", offline: false }
    })
    expect(JSON.stringify(searchRes)).not.toContain("search_passkey_77")
    expect(JSON.stringify(searchRes)).toContain(":6970/<redacted>/announce")

    // 4. SwarmGetRepoInfo
    const repoRes = await dispatchHostControlMcpTool(
      backend,
      "SwarmGetRepoInfo",
      { repoId: "Qwen/Qwen3-8B-GGUF" },
      "/tmp"
    )
    expect(invokeCalls.at(-1)).toEqual({
      method: "localModelSwarmRepoInfo",
      params: { repoId: "Qwen/Qwen3-8B-GGUF" }
    })
    expect(JSON.stringify(repoRes)).not.toContain("repo_passkey_88")

    // 5. SwarmDownload with repoId (no magnet) -> resolves via localModelSwarmRepoInfo first!
    const beforeDlCount = invokeCalls.length
    const dlRes = (await dispatchHostControlMcpTool(
      backend,
      "SwarmDownload",
      { repoId: "Qwen/Qwen3-8B-GGUF", pathInRepo: "Qwen3-8B-Q4_K_M.gguf" },
      "/tmp"
    )) as Record<string, unknown>
    expect(dlRes["ok"]).toBe(true)
    expect(dlRes["resolvedFromRepoInfo"]).toBe(true)
    expect(invokeCalls[beforeDlCount]?.method).toBe("localModelSwarmRepoInfo")
    expect(invokeCalls[beforeDlCount + 1]?.method).toBe("localModelSwarmAddTransfer")
    expect(invokeCalls[beforeDlCount + 1]?.params["magnet"]).toContain("magnet:?xt=urn:btmh:1220bbb")
    expect(invokeCalls[beforeDlCount + 1]?.params["sha256"]).toBe("e".repeat(64))
    expect(JSON.stringify(dlRes)).not.toContain("pfct_")

    // 6. SwarmControl
    const ctrlRes = (await dispatchHostControlMcpTool(
      backend,
      "SwarmControl",
      { action: "verify", torrentId: "tor_qwen3" },
      "/tmp"
    )) as Record<string, unknown>
    expect(ctrlRes["ok"]).toBe(true)
    expect(invokeCalls.at(-1)).toEqual({
      method: "localModelSwarmAction",
      params: { action: "verify", torrentId: "tor_qwen3" }
    })

    // 7. SwarmSetConfig (maps enabled -> seedEnabled)
    const cfgRes = (await dispatchHostControlMcpTool(
      backend,
      "SwarmSetConfig",
      { enabled: false, maxUploadMbps: 10, maxDownloadMbps: 50, hfFirst: true },
      "/tmp"
    )) as Record<string, unknown>
    expect(cfgRes["ok"]).toBe(true)
    expect(invokeCalls.at(-1)).toEqual({
      method: "localModelSetSwarmConfig",
      params: { seedEnabled: false, maxUploadMbps: 10, maxDownloadMbps: 50, hfFirst: true }
    })
    expect(cfgRes["config"]).toEqual({
      enabled: false,
      maxUploadMbps: 10,
      maxDownloadMbps: 50,
      hfFirst: true
    })

    // 8. SwarmPublish (maps repo -> repoId, files -> filePaths, defaults dryRun: true)
    const pubRes = (await dispatchHostControlMcpTool(
      backend,
      "SwarmPublish",
      {
        repo: "Qwen/Qwen3-8B-GGUF",
        files: ["/Users/test/.openagents/models/Qwen3-8B-Q4_K_M.gguf"],
        quant: "Q4_K_M"
      },
      "/tmp"
    )) as Record<string, unknown>
    expect(pubRes["ok"]).toBe(true)
    expect(pubRes["dryRun"]).toBe(true)
    expect(invokeCalls.at(-1)).toEqual({
      method: "localModelSwarmSubmit",
      params: {
        repoId: "Qwen/Qwen3-8B-GGUF",
        filePaths: ["/Users/test/.openagents/models/Qwen3-8B-Q4_K_M.gguf"],
        quant: "Q4_K_M",
        dryRun: true
      }
    })
    expect(JSON.stringify(pubRes)).not.toContain("pfct_")

    // 9. SwarmGetGlobalPyramid
    const pyramidRes = await dispatchHostControlMcpTool(
      backend,
      "SwarmGetGlobalPyramid",
      {},
      "/tmp"
    )
    expect(invokeCalls.at(-1)).toEqual({
      method: "localModelSwarmPiratefacePyramid",
      params: {}
    })
    expect(JSON.stringify(pyramidRes)).not.toContain("pyramid_passkey_11")
    expect(JSON.stringify(pyramidRes)).toContain(":6970/<redacted>/scrape")
  })
})
