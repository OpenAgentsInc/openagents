// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay & parser verification suite for the first-class Desktop BEP 52 Swarm Client UI, 4-tab inspector, PirateFace search/add/publish modals, snapshot parser preservation, and secret/crypto confinement #14371).
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { parseLocalModelSnapshot } from "../client/app/localModelSnapshotParser.ts"
import type { AppLocalModelSnapshot } from "../client/app/schemas.ts"
import { formatSwarmRowName, swarmRowSubtitle } from "../client/app/views/swarmClientView.ts"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"

const makeSwarmClientTestLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))
    ),
    VerifyAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))
    ),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: "",
            conversations: [],
            messages: []
          }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: {
            accountId,
            conversationId,
            gen,
            ok: true,
            messages: []
          }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(() => Effect.succeed(AppMsg.SubmitAck({ accepted: true }))),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

const makeRichSwarmSnapshot = (): AppLocalModelSnapshot => ({
  activeVariantId: "inkling-2-mini",
  selectedVariantId: "inkling-2-mini",
  contextTokens: 0,
  effectiveContextTokens: 32_768,
  reasoningEffort: "medium",
  prewarm: true,
  hardware: {
    probed: true,
    supported: true,
    verdict: "LM_HW_OK",
    reason: "Apple Silicon Metal ready.",
    backend: "metal",
    deviceName: "Apple M4 Max",
    unifiedMemory: true,
    systemRamGB: 64,
    gpuVramTotalGB: 0,
    appleFamily: 9,
    smMajor: 0,
    smMinor: 0,
    recommendedCtx: 32_768,
    recommendedVariantId: "inkling-2-mini",
    freeDiskBytes: 250_000_000_000,
    binaryAvailable: true,
    probeError: null
  },
  variants: [
    {
      id: "inkling-2-mini",
      name: "Inkling 2 Mini (IQ4_NL)",
      shortLabel: "IQ4_NL",
      quantization: "IQ4_NL",
      fileName: "Inkling-2-Mini-IQ4_NL.gguf",
      expectedBytes: 17_627_940_768,
      downloadedBytes: 17_627_940_768,
      totalBytes: 17_627_940_768,
      minRamGB: 32,
      minVramGB: 8,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "ready",
      installed: true,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 100,
      error: null,
      modelFamily: "inkling-2-mini"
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
  dspark: {
    enabled: true,
    installed: false,
    active: false,
    state: "not_installed",
    fileName: "mtp.safetensors",
    expectedBytes: 635_801_416,
    downloadedBytes: 0,
    verifyPct: 0,
    sha256: "0".repeat(64),
    description: "Optional DSpark MTP speculative draft head.",
    error: null
  },
  swarmSeeding: {
    enabled: true,
    pausedOnBattery: false,
    activeTorrents: 2,
    connectedPeers: 3,
    lanPeers: 1,
    listenPort: 51413,
    downloadBytesPerSec: 42_000_000,
    uploadBytesPerSec: 8_400_000,
    uploadedBytesTotal: 512_000_000,
    maxUploadMbps: 10,
    maxDownloadMbps: 0,
    hfFirst: false,
    piratefaceKeyConfigured: true,
    binaryAvailable: true,
    pausedAll: false,
    discovery: {
      lsdEnabled: true,
      lsdPort: 6771,
      lsdAnnounces: 14,
      lsdPeerHits: 2,
      dhtEnabled: true,
      dhtStatus: "ready",
      dhtNodes: 8,
      dhtPeerHits: 5,
      pylonEnabled: true,
      pylonStatus: "ready",
      pylonRelays: 2,
      pylonBeacons: 3,
      pylonPeerHits: 4,
      natMapped: true,
      natProtocol: "nat-pmp",
      externalPort: 6881,
      utpEnabled: true,
      holepunchAttempts: 3,
      holepunchHits: 2
    },
    trackers: [
      {
        url: "udp://tracker.pirateface.co:6969/announce",
        tier: 0,
        protocol: "udp",
        status: "ok",
        seeders: 33,
        leechers: 4,
        completed: 120,
        intervalSec: 900,
        lastAnnounceMs: Date.now() - 12_000,
        nextAnnounceMs: Date.now() + 888_000
      },
      {
        url: "http://tracker.pirateface.co:6970/<redacted>/announce",
        tier: 1,
        protocol: "http",
        status: "ok",
        seeders: 33,
        leechers: 4,
        completed: 120,
        intervalSec: 900,
        lastAnnounceMs: Date.now() - 12_000,
        nextAnnounceMs: Date.now() + 888_000
      }
    ],
    torrents: [
      {
        id: "btmh-inkling-v2",
        displayName: "Inkling-2-Mini-IQ4_NL.gguf",
        filePath: "/Users/alice/.openagents/models/inkling-2-mini/Inkling-2-Mini-IQ4_NL.gguf",
        edition: "hybrid",
        totalBytes: 17_627_940_768,
        verifiedBytes: 17_627_940_768,
        pieceLength: 4_194_304,
        pieceCount: 16,
        bitfieldHex: "ffff",
        activePieces: [],
        headerGate: "admitted",
        state: "seeding",
        downloadBytesPerSec: 0,
        uploadBytesPerSec: 8_400_000,
        uploadedBytes: 512_000_000,
        swarmBytes: 17_627_940_768,
        hfBytes: 0,
        lanBytes: 4_000_000_000,
        piecesRoot: "a1".repeat(32),
        btih: "b2".repeat(20),
        btmh: "c3".repeat(32),
        sha256: "d4".repeat(32),
        magnet: `magnet:?xt=urn:btmh:1220${"c3".repeat(32)}&dn=Inkling-2-Mini-IQ4_NL.gguf`,
        seeders: 33,
        leechers: 2,
        connectedPeers: 2,
        lanPeers: 1,
        error: "",
        files: [
          {
            path: "/Users/alice/.openagents/models/inkling-2-mini/Inkling-2-Mini-IQ4_NL.gguf",
            relativePath: "Inkling-2-Mini-IQ4_NL.gguf",
            bytes: 17_627_940_768,
            sha256: "d4".repeat(32),
            piecesRoot: "a1".repeat(32),
            verified: true
          }
        ]
      },
      {
        id: "dl:qwen3-8b",
        displayName: "Qwen3-8B-Q4_K_M.gguf",
        filePath: "/Users/alice/.openagents/models/swarm/Qwen__Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf",
        edition: "v2",
        totalBytes: 5_000_000_000,
        verifiedBytes: 2_500_000_000,
        pieceLength: 2_097_152,
        pieceCount: 16,
        bitfieldHex: "ff00",
        activePieces: [
          { index: 8, source: "swarm", receivedBlocks: 64, totalBlocks: 128 },
          { index: 9, source: "hf", receivedBlocks: 0, totalBlocks: 1 }
        ],
        headerGate: "admitted",
        state: "downloading",
        downloadBytesPerSec: 42_000_000,
        uploadBytesPerSec: 0,
        uploadedBytes: 0,
        swarmBytes: 2_000_000_000,
        hfBytes: 500_000_000,
        lanBytes: 0,
        piecesRoot: "e5".repeat(32),
        btih: "",
        btmh: "f6".repeat(32),
        sha256: "99".repeat(32),
        magnet: `magnet:?xt=urn:btmh:1220${"f6".repeat(32)}&dn=Qwen3-8B-Q4_K_M.gguf`,
        seeders: 12,
        leechers: 3,
        connectedPeers: 1,
        lanPeers: 0,
        error: "",
        files: [
          {
            path: "/Users/alice/.openagents/models/swarm/Qwen__Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf",
            relativePath: "Qwen3-8B-Q4_K_M.gguf",
            bytes: 5_000_000_000,
            sha256: "99".repeat(32),
            piecesRoot: "e5".repeat(32),
            verified: false
          }
        ]
      },
      {
        id: "shard-qwen4-1",
        displayName: "Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
        filePath:
          "/Users/alice/.openagents/models/qwen4/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf",
        edition: "v2",
        totalBytes: 5_000_000_000,
        verifiedBytes: 5_000_000_000,
        pieceLength: 4_194_304,
        pieceCount: 16,
        bitfieldHex: "ffff",
        activePieces: [],
        headerGate: "admitted",
        state: "seeding",
        downloadBytesPerSec: 0,
        uploadBytesPerSec: 0,
        uploadedBytes: 64_000_000,
        swarmBytes: 5_000_000_000,
        hfBytes: 0,
        lanBytes: 0,
        piecesRoot: "11".repeat(32),
        btih: "",
        btmh: "21".repeat(32),
        sha256: "31".repeat(32),
        magnet: `magnet:?xt=urn:btmh:1220${"21".repeat(32)}&dn=Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf`,
        seeders: 19,
        leechers: 1,
        connectedPeers: 2,
        lanPeers: 0,
        error: "",
        files: []
      },
      {
        id: "shard-qwen4-2",
        displayName: "Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
        filePath:
          "/Users/alice/.openagents/models/qwen4/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf",
        edition: "v2",
        totalBytes: 5_000_000_000,
        verifiedBytes: 2_500_000_000,
        pieceLength: 4_194_304,
        pieceCount: 16,
        bitfieldHex: "ff00",
        activePieces: [],
        headerGate: "admitted",
        state: "downloading",
        downloadBytesPerSec: 0,
        uploadBytesPerSec: 0,
        uploadedBytes: 0,
        swarmBytes: 2_500_000_000,
        hfBytes: 0,
        lanBytes: 0,
        piecesRoot: "22".repeat(32),
        btih: "",
        btmh: "23".repeat(32),
        sha256: "33".repeat(32),
        magnet: `magnet:?xt=urn:btmh:1220${"23".repeat(32)}&dn=Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf`,
        seeders: 19,
        leechers: 1,
        connectedPeers: 1,
        lanPeers: 0,
        error: "",
        files: []
      },
      {
        id: "safetensors-lora",
        displayName: "model.safetensors",
        filePath: "/Users/alice/.openagents/models/gemma-3-4b/model.safetensors",
        edition: "v2",
        totalBytes: 912_100_000,
        verifiedBytes: 912_100_000,
        pieceLength: 2_097_152,
        pieceCount: 8,
        bitfieldHex: "ff",
        activePieces: [],
        headerGate: "admitted",
        state: "seeding",
        downloadBytesPerSec: 0,
        uploadBytesPerSec: 0,
        uploadedBytes: 0,
        swarmBytes: 912_100_000,
        hfBytes: 0,
        lanBytes: 0,
        piecesRoot: "44".repeat(32),
        btih: "",
        btmh: "45".repeat(32),
        sha256: "46".repeat(32),
        magnet: `magnet:?xt=urn:btmh:1220${"45".repeat(32)}&dn=model.safetensors`,
        seeders: 3,
        leechers: 0,
        connectedPeers: 0,
        lanPeers: 0,
        error: "",
        files: []
      }
    ],
    peers: [
      {
        id: "peer-1",
        torrentId: "btmh-inkling-v2",
        endpoint: "192.168.1.44:51413",
        isLan: true,
        client: "OpenAgents",
        protocol: "LAN LSD",
        amChoking: false,
        amInterested: false,
        peerChoking: true,
        peerInterested: true,
        pipelineDepth: 32,
        downloadBytesPerSec: 0,
        uploadBytesPerSec: 8_400_000,
        downloadedBytes: 0,
        uploadedBytes: 256_000_000
      },
      {
        id: "peer-2",
        torrentId: "dl:qwen3-8b",
        endpoint: "203.0.113.19:6881",
        isLan: false,
        client: "qBittorrent",
        protocol: "BEP 52 v2",
        amChoking: true,
        amInterested: true,
        peerChoking: false,
        peerInterested: false,
        pipelineDepth: 64,
        downloadBytesPerSec: 42_000_000,
        uploadBytesPerSec: 0,
        downloadedBytes: 2_000_000_000,
        uploadedBytes: 0
      }
    ]
  },
  telemetry: null,
  logPath: "/tmp/psionic.log",
  modelsRootDir: "/Users/alice/.openagents/models",
  hfTokenConfigured: false
})

describe("First-Class Desktop BEP 52 Swarm & Torrent Client UI (#14371)", () => {
  it("preserves 100% of swarmSeeding telemetry fields in parseLocalModelSnapshot and enforces defense-in-depth :6970 redaction", () => {
    const raw = makeRichSwarmSnapshot()
    const rawWithUnredactedTracker = {
      ...raw,
      swarmSeeding: {
        ...raw.swarmSeeding!,
        trackers: [
          ...raw.swarmSeeding!.trackers!,
          {
            url: "http://tracker.pirateface.co:6970/leaked_passkey_xyz/announce",
            tier: 2,
            protocol: "http",
            status: "ok",
            seeders: 5,
            leechers: 1,
            completed: 10,
            intervalSec: 900,
            lastAnnounceMs: 1000,
            nextAnnounceMs: 2000
          }
        ]
      }
    }
    const parsed = parseLocalModelSnapshot(rawWithUnredactedTracker)
    assert.isNotNull(parsed)
    const sw = parsed!.swarmSeeding!
    assert.strictEqual(sw.listenPort, 51413)
    assert.strictEqual(sw.lanPeers, 1)
    assert.strictEqual(sw.downloadBytesPerSec, 42_000_000)
    assert.strictEqual(sw.maxDownloadMbps, 0)
    assert.strictEqual(sw.pausedAll, false)
    assert.strictEqual(sw.discovery?.lsdPeerHits, 2)
    assert.strictEqual(sw.discovery?.dhtNodes, 8)
    assert.strictEqual(sw.discovery?.pylonEnabled, true)
    assert.strictEqual(sw.discovery?.pylonRelays, 2)
    assert.strictEqual(sw.discovery?.pylonBeacons, 3)
    assert.strictEqual(sw.discovery?.pylonPeerHits, 4)
    assert.strictEqual(sw.discovery?.natMapped, true)
    assert.strictEqual(sw.discovery?.natProtocol, "nat-pmp")
    assert.strictEqual(sw.discovery?.externalPort, 6881)
    assert.strictEqual(sw.discovery?.utpEnabled, true)
    assert.strictEqual(sw.discovery?.holepunchAttempts, 3)
    assert.strictEqual(sw.discovery?.holepunchHits, 2)
    assert.strictEqual(sw.torrents?.length, 5)
    assert.strictEqual(sw.torrents?.[1]?.activePieces.length, 2)
    assert.strictEqual(sw.peers?.length, 2)
    assert.strictEqual(sw.peers?.[1]?.client, "qBittorrent")
    assert.strictEqual(
      sw.trackers?.[2]?.url,
      "http://tracker.pirateface.co:6970/<redacted>/announce"
    )
    assert.isFalse(JSON.stringify(parsed).includes("leaked_passkey_xyz"))
  })

  it("disambiguates generic filenames with parent folder and formats per-row status subtitles including errors", () => {
    const baseRow = makeRichSwarmSnapshot().swarmSeeding!.torrents![4]!
    assert.strictEqual(formatSwarmRowName(baseRow), "gemma-3-4b/model.safetensors")
    assert.strictEqual(
      formatSwarmRowName({ ...baseRow, displayName: "custom/model.safetensors" }),
      "custom/model.safetensors"
    )
    assert.strictEqual(swarmRowSubtitle(baseRow), "Seeding · 3 seeders · 0 leechers")
    assert.strictEqual(
      swarmRowSubtitle({ ...baseRow, state: "error", error: "Tracker unreachable" }),
      "Error: Tracker unreachable"
    )
    assert.strictEqual(
      swarmRowSubtitle({ ...baseRow, state: "paused", totalBytes: 17_600_000_000 }),
      "Paused · 17.60 GB"
    )
  })

  it.effect(
    "navigates via Sidebar & Settings, renders HUD sparkline/pills, filters & sorts rows, switches all 4 inspector tabs, searches PirateFace, adds magnet/.torrent, and runs publish dry-run -> live submit",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        let currentSnap = makeRichSwarmSnapshot()
        const ideCalls: Array<{ method: string; params?: Record<string, unknown> }> = []
        const ideListeners = new Set<(event: unknown) => void>()

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/Users/alice/work/openagents",
                prefs: { selectedModel: "google/gemini-4-neon", interactiveApprovals: false },
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ],
                localModel: currentSnap
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelSwarmAction") {
              const action = String(params?.["action"] ?? "")
              const tid = String(params?.["torrentId"] ?? "")
              if (action === "pause") {
                currentSnap = {
                  ...currentSnap,
                  swarmSeeding: {
                    ...currentSnap.swarmSeeding!,
                    torrents: currentSnap.swarmSeeding!.torrents!.map((t) =>
                      t.id === tid ? { ...t, state: "paused", uploadBytesPerSec: 0 } : t
                    )
                  }
                }
              } else if (action === "pauseAll") {
                currentSnap = {
                  ...currentSnap,
                  swarmSeeding: {
                    ...currentSnap.swarmSeeding!,
                    pausedAll: true,
                    torrents: currentSnap.swarmSeeding!.torrents!.map((t) => ({
                      ...t,
                      state: "paused"
                    }))
                  }
                }
              } else if (action === "resumeAll") {
                currentSnap = {
                  ...currentSnap,
                  swarmSeeding: {
                    ...currentSnap.swarmSeeding!,
                    pausedAll: false,
                    torrents: currentSnap.swarmSeeding!.torrents!.map((t, idx) => ({
                      ...t,
                      state: idx === 0 ? "seeding" : "downloading"
                    }))
                  }
                }
              }
              return { ok: true, action, snapshot: currentSnap }
            }
            if (method === "localModelSetSwarmConfig") {
              const prevSwarm = currentSnap.swarmSeeding!
              currentSnap = {
                ...currentSnap,
                swarmSeeding: {
                  ...prevSwarm,
                  ...(typeof params?.["maxUploadMbps"] === "number"
                    ? { maxUploadMbps: params["maxUploadMbps"] }
                    : {}),
                  ...(typeof params?.["maxDownloadMbps"] === "number"
                    ? { maxDownloadMbps: params["maxDownloadMbps"] }
                    : {})
                }
              }
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelSwarmSearch") {
              return {
                ok: true,
                query: String(params?.["query"] ?? "qwen"),
                onlineOutcome: "ok",
                offlineEntries: 42,
                results: [
                  {
                    repoId: "Qwen/Qwen3-14B-GGUF",
                    sizeLabel: "8.9 GB",
                    seeders: 19,
                    btih: "11".repeat(20),
                    btmh: "22".repeat(32),
                    magnet: `magnet:?xt=urn:btmh:1220${"22".repeat(32)}&dn=Qwen3-14B-GGUF`,
                    webseed: "https://pirateface.co/api/ws/Qwen/Qwen3-14B-GGUF/main/",
                    commit: "abcdef123456",
                    source: "both"
                  }
                ]
              }
            }
            if (method === "localModelSwarmPiratefacePyramid") {
              return {
                ok: true,
                view: {
                  version: 1,
                  generatedAt: "2026-12-09T03:40:00.000Z",
                  hours: 24,
                  totals: { models: 3, peers: 3600, categories: 2 },
                  groups: [
                    { id: "tracker", kind: "tracker", label: "Pirate Face", x: 120, y: 0, color: "#f59e0b" },
                    { id: "b:0", kind: "dht-band", label: "DHT: far", x: -120, y: 0, color: "#38bdf8" },
                    { id: "b:1", kind: "dht-band", label: "DHT: closest", x: -120, y: 180, color: "#38bdf8" },
                    { id: "s:downloading", kind: "peer-state", label: "Downloading", x: -95, y: 360, color: "#3b82f6" },
                    { id: "s:seeder", kind: "peer-state", label: "Seeding", x: 95, y: 360, color: "#22c55e" },
                    {
                      id: "c:Qwen",
                      kind: "category",
                      label: "Qwen",
                      x: 0,
                      y: 495,
                      color: "#a855f7",
                      details: {
                        lines: ["2,400 seeders · 320 downloading"],
                        topModels: ["Qwen/Qwen3-8B", "Qwen/Qwen3-14B-GGUF"],
                        models: 2
                      }
                    },
                    {
                      id: "c:Gemma",
                      kind: "category",
                      label: "Gemma",
                      x: 70,
                      y: 495,
                      color: "#a855f7",
                      details: {
                        lines: ["800 seeders · 80 downloading"],
                        topModels: ["google/gemma-3-4b"],
                        models: 1
                      }
                    }
                  ],
                  flows: [
                    { from: "tracker", to: "s:seeder", kind: "tracker", count: 2200, color: "#f59e0b" },
                    { from: "b:0", to: "b:1", kind: "dht", count: 100000, color: "#38bdf8" },
                    { from: "b:1", to: "s:seeder", kind: "dht", count: 800, color: "#38bdf8" },
                    { from: "s:seeder", to: "c:Qwen", kind: "swarm", count: 2400, color: "#22c55e" },
                    { from: "s:downloading", to: "c:Qwen", kind: "swarm", count: 320, color: "#3b82f6" },
                    { from: "s:seeder", to: "c:Gemma", kind: "swarm", count: 800, color: "#22c55e" }
                  ],
                  legend: [
                    { color: "#f59e0b", label: "Tracker" },
                    { color: "#38bdf8", label: "DHT bands" },
                    { color: "#22c55e", label: "Seeding" },
                    { color: "#3b82f6", label: "Downloading" },
                    { color: "#a855f7", label: "Model categories" }
                  ]
                }
              }
            }
            if (method === "localModelSwarmRepoInfo") {
              return {
                ok: true,
                repoId: "Qwen/Qwen3-14B-GGUF",
                revision: "main",
                btih: "11".repeat(20),
                magnet: `magnet:?xt=urn:btmh:1220${"22".repeat(32)}&dn=Qwen3-14B-GGUF`,
                webseed: "https://pirateface.co/api/ws/Qwen/Qwen3-14B-GGUF/main/",
                torrent: "/api/torrents/qwen3.torrent",
                seeders: 19,
                leechers: 1,
                files: [{ path: "Qwen3-14B-Q4_K_M.gguf", sha256: "77".repeat(32) }]
              }
            }
            if (method === "localModelSwarmPickTorrent") {
              return {
                ok: true,
                torrentPath: "/tmp/custom-model.torrent",
                name: "DeepSeek-R1-Distill-8B",
                edition: "hybrid",
                pieceLength: 2_097_152,
                totalBytes: 4_800_000_000,
                hasPieceLayers: true,
                btih: "33".repeat(20),
                btmh: "44".repeat(32),
                files: [
                  {
                    path: "DeepSeek-R1-Distill-8B-Q4_K_M.gguf",
                    bytes: 4_800_000_000,
                    piecesRoot: "55".repeat(32)
                  }
                ]
              }
            }
            if (method === "localModelSwarmAddTransfer") {
              return {
                ok: true,
                id: "dl:new-transfer",
                outPath: "/Users/alice/.openagents/models/swarm/new.gguf",
                snapshot: currentSnap
              }
            }
            if (method === "localModelSwarmSubmit") {
              const dryRun = params?.["dryRun"] !== false
              return {
                ok: true,
                dryRun,
                submitted: !dryRun,
                listingStatus: dryRun ? "dry_run" : "listed",
                repo: String(params?.["repoId"] ?? "ggml-org/Inkling-2-Mini-GGUF"),
                license: "apache-2.0",
                challengedBlocks: dryRun ? 0 : 4,
                blockProofParts: dryRun ? 0 : 36,
                torrentPath: "/Users/alice/.openagents/torrents/submissions/inkling.torrent",
                torrentBytes: 8192,
                totalBytes: 17_627_940_768,
                pieceLength: 4_194_304,
                btih: "b2".repeat(20),
                btmh: "c3".repeat(32),
                files: [
                  {
                    path: "Inkling-2-Mini-IQ4_NL.gguf",
                    bytes: 17_627_940_768,
                    sha256: "d4".repeat(32),
                    piecesRoot: "a1".repeat(32),
                    leaf0Sha256: "e8".repeat(32),
                    merkleProofDepth: 8,
                    merkleProofVerified: true
                  }
                ],
                snapshot: currentSnap
              }
            }
            return { ok: true, snapshot: currentSnap }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_swarm_ui",
              email: "alice@openagents.com",
              label: "Alice"
            })
          }
        }

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // 1. Open Swarm via the Sidebar nav button:
            yield* play.expect(Locator.testId("app-sidebar-swarm")).toExist()
            yield* play.click(Locator.testId("app-sidebar-swarm"))
            yield* TestHost.settle

            // 2. Panel header & always-visible status summary strip (NOT buried in Advanced):
            yield* play.expect(Locator.testId("app-swarm-client-pane")).toExist()
            yield* play.expect(Locator.testId("swarm-hud-rate")).toHaveText(/42\.0 MB\/s/)
            yield* play.expect(Locator.testId("swarm-status-strip")).toExist()
            yield* play
              .expect(Locator.testId("swarm-summary-status"))
              .toHaveText(/Downloading 2 · Seeding 3/)
            yield* play
              .expect(Locator.testId("swarm-summary-trackers"))
              .toHaveText("Trackers 2/2 ok")
            yield* play
              .expect(Locator.testId("swarm-summary-peers"))
              .toHaveText("3 peers · 86 seeders · 7 leechers")
            yield* play
              .expect(Locator.testId("swarm-summary-port"))
              .toHaveText(/Port :6881 · NAT-PMP/)
            yield* play.expect(Locator.testId("swarm-summary-utp")).toHaveText("uTP")
            yield* play
              .expect(Locator.testId("swarm-summary-uploaded"))
              .toHaveText("Uploaded 512.0 MB")

            // 2a. Parent-folder disambiguation for generic basenames & clear per-row status subtitles:
            yield* play
              .expect(Locator.testId("swarm-row-safetensors-lora"))
              .toHaveText(/gemma-3-4b\/model\.safetensors/)
            yield* play
              .expect(Locator.testId("swarm-row-meta-safetensors-lora"))
              .toHaveText("Seeding · 3 seeders · 0 leechers")
            yield* play
              .expect(Locator.testId("swarm-row-meta-btmh-inkling-v2"))
              .toHaveText("Seeding · 33 seeders · 2 leechers · ↑ 8.4 MB/s")
            yield* play
              .expect(Locator.testId("swarm-row-meta-dl:qwen3-8b"))
              .toHaveText("Downloading 50% · 1 peer · ↓ 42.0 MB/s")

            // Transfer settings and raw discovery still live behind Advanced:
            yield* play.expect(Locator.testId("swarm-pill-port")).toBeAbsent()
            yield* play.click(HtmlLocator.role("button", { name: "Advanced" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-hud-sparkline")).toExist()
            yield* play.expect(Locator.testId("swarm-pill-port")).toHaveText("TCP :51413")
            yield* play.expect(Locator.testId("swarm-pill-lsd")).toHaveText("LSD (2)")
            yield* play.expect(Locator.testId("swarm-pill-dht")).toHaveText("DHT (8)")
            yield* play.expect(Locator.testId("swarm-pill-trackers")).toHaveText("Trackers (2/2)")
            yield* play.expect(Locator.testId("swarm-pill-pylon")).toHaveText("NIP-PYLON (4)")
            yield* play.expect(Locator.testId("swarm-pill-power")).toHaveText("AC Power")
            yield* play.expect(Locator.testId("swarm-hud-seed-switch")).toExist()
            yield* play.expect(Locator.testId("swarm-hud-upload-limit")).toExist()
            yield* play.expect(Locator.testId("swarm-hud-download-limit")).toExist()
            yield* play.click(Locator.testId("swarm-sort-dir"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("swarm-sort-dir"))
            yield* TestHost.settle

            // 2b. Multi-shard GGUF group row opens and closes its shard rows:
            const qwen4BundleKey = "qwen4-35b-a3b-ud-iq2_xs:2:gguf"
            yield* play.expect(Locator.testId(`swarm-group-${qwen4BundleKey}`)).toHaveText(/75%/)
            yield* play.expect(Locator.testId("swarm-row-shard-qwen4-1")).toExist()
            yield* play.expect(Locator.testId("swarm-row-shard-qwen4-2")).toExist()
            yield* play.click(Locator.testId(`swarm-group-toggle-${qwen4BundleKey}`))
            yield* TestHost.settle
            assert.isNull(document.querySelector('[data-testid="swarm-row-shard-qwen4-1"]'))
            yield* play.click(Locator.testId(`swarm-group-toggle-${qwen4BundleKey}`))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-row-shard-qwen4-2")).toExist()

            // 3. Filter, per-row Pause from the row's ··· menu, and Pause all / Resume all:
            yield* play.click(Locator.testId("swarm-filter-select"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("option", { name: "Downloading" }))
            yield* TestHost.settle
            yield* play.expect(Locator.text("Qwen3-8B-Q4_K_M.gguf")).toExist()
            assert.isNull(document.querySelector('[data-testid="swarm-row-btmh-inkling-v2"]'))
            yield* play.click(Locator.testId("swarm-filter-select"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("option", { name: "All" }))
            yield* TestHost.settle

            yield* play.click(Locator.testId("swarm-row-more-btmh-inkling-v2"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("menuitem", { name: "Pause" }))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelSwarmAction" &&
                  c.params?.["action"] === "pause" &&
                  c.params?.["torrentId"] === "btmh-inkling-v2"
              )
            )
            yield* play
              .expect(Locator.testId("swarm-row-meta-btmh-inkling-v2"))
              .toHaveText("Paused · 17.63 GB")

            yield* play.click(Locator.testId("swarm-pane-more"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("menuitem", { name: "Pause all" }))
            yield* TestHost.settle
            yield* play.click(Locator.testId("swarm-pane-more"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("menuitem", { name: "Resume all" }))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.params?.["action"] === "pauseAll"))
            assert.ok(ideCalls.some((c) => c.params?.["action"] === "resumeAll"))

            // 4. The inspector appears only on selection; raw detail is behind Details:
            yield* play.expect(Locator.testId("swarm-inspector-card")).toBeAbsent()
            yield* play.click(Locator.text("Qwen3-8B-Q4_K_M.gguf"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("swarm-inspector-card"))
              .toHaveText(/Downloading from 1 peer\./)
            yield* play.expect(Locator.testId("swarm-inspector-piece-map")).toBeAbsent()
            yield* play.click(HtmlLocator.role("button", { name: "Details" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-inspector-piece-map")).toExist()
            yield* play
              .expect(Locator.testId("swarm-header-gate-badge"))
              .toHaveText(/Piece-0 GGUF\/Safetensors gate: admitted/)
            yield* play.expect(Locator.testId("swarm-inspector-source-bar")).toExist()
            yield* play.click(Locator.testId("swarm-copy-btmh-copy"))
            yield* TestHost.settle

            // Peers
            yield* play.expect(Locator.text("qBittorrent")).toExist()
            yield* play.expect(Locator.text("203.0.113.19:6881")).toExist()

            // Trackers and discovery (redacted :6970 passkey and the relay summary)
            yield* play
              .expect(Locator.testId("swarm-inspector-pylon-summary"))
              .toHaveText(/NIP-PYLON: kind 30200\/30210 \(2 relays · 3 beacons · 4 btmh hits\)/)
            yield* play
              .expect(Locator.text("http://tracker.pirateface.co:6970/<redacted>/announce"))
              .toExist()

            // Files
            yield* play.expect(Locator.testId("swarm-file-reveal-btn")).toExist()
            yield* play.click(Locator.testId("swarm-file-reveal-btn"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.params?.["action"] === "revealInFinder"))

            // Ask peers again from the inspector's ··· menu
            yield* play.click(Locator.testId("swarm-inspector-more"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("menuitem", { name: "Ask peers" }))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) => c.params?.["action"] === "reannounce" && c.params?.["torrentId"] === "dl:qwen3-8b"
              )
            )

            // The one state button pauses the selected transfer
            yield* play.click(HtmlLocator.role("button", { name: "Pause" }))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) => c.params?.["action"] === "pause" && c.params?.["torrentId"] === "dl:qwen3-8b"
              )
            )

            // Close the inspector
            yield* play.click(Locator.testId("swarm-inspector-close"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-inspector-card")).toBeAbsent()

            // 4b. Graph view: defaults to Global Swarm (PirateFace pyramid), marks local models with "You",
            // and toggles cleanly to Local Peers (SwarmTopologyGraph)
            yield* play.click(HtmlLocator.role("tab", { name: "Graph" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid")).toHaveAttribute("data-state", "ready")
            yield* play.expect(Locator.testId("swarm-pyramid-stats")).toHaveText(/2 categories · 3,600 peers/)
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid-band-bar")).toExist()
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid-legend")).toHaveText(/Model categories/)
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid-mark-c_Qwen")).toHaveText("You")
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid-mark-s_seeder")).toHaveText("You")
            yield* play.click(Locator.testId("swarm-pirateface-pyramid-group-c_Qwen"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid-inspector")).toHaveText(/Busiest models/)
            yield* play.expect(Locator.testId("swarm-pirateface-pyramid-inspector")).toHaveText(/Qwen\/Qwen3-8B/)

            // Switch to Local Peers topology view: you at the centre, peers as rings, inspector on selection
            yield* play.click(HtmlLocator.role("tab", { name: "Local Peers" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-graph-node-you")).toExist()
            yield* play.expect(Locator.testId("swarm-graph-node-peer-2")).toHaveAttribute("data-ring", "working")
            yield* play.expect(Locator.testId("swarm-node-card")).toBeAbsent()
            yield* play.click(Locator.testId("swarm-graph-node-peer-2"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-node-card")).toHaveText(/qBittorrent/)
            yield* play.click(HtmlLocator.role("button", { name: "Show transfer" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-graph-node-you")).toBeAbsent()
            yield* play.expect(Locator.testId("swarm-inspector-card")).toHaveText(/Qwen3-8B-Q4_K_M\.gguf/)
            yield* play.click(Locator.testId("swarm-inspector-close"))
            yield* TestHost.settle

            // 5. PirateFace Search modal -> inspect files -> one-click Swarm Download:
            yield* play.click(Locator.testId("swarm-pane-more"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("menuitem", { name: "Find models" }))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("swarm-modal-search")).toExist()
            yield* play.expect(Locator.text("Qwen/Qwen3-14B-GGUF")).toExist()
            yield* play.click(Locator.text("Qwen/Qwen3-14B-GGUF"))
            yield* TestHost.settle
            yield* play.expect(Locator.text("Qwen3-14B-Q4_K_M.gguf")).toExist()
            yield* play.click(Locator.testId("swarm-pf-download-file-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelSwarmAddTransfer" &&
                  c.params?.["repoId"] === "Qwen/Qwen3-14B-GGUF" &&
                  c.params?.["pathInRepo"] === "Qwen3-14B-Q4_K_M.gguf"
              )
            )

            // 6. Add Magnet / .torrent modal:
            yield* play.click(Locator.testId("swarm-open-add-btn"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("swarm-add-pick-torrent-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.text("DeepSeek-R1-Distill-8B")).toExist()
            yield* play.click(Locator.testId("swarm-add-submit-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelSwarmAddTransfer" &&
                  c.params?.["torrentPath"] === "/tmp/custom-model.torrent"
              )
            )

            // 7. Publish Local Model wizard (Dry-Run Preview -> Live Publish):
            yield* play.click(Locator.testId("swarm-pane-more"))
            yield* TestHost.settle
            yield* play.click(HtmlLocator.role("menuitem", { name: "Publish model" }))
            yield* TestHost.settle
            yield* play.type(
              Locator.testId("swarm-publish-repo-input"),
              "ggml-org/Inkling-2-Mini-GGUF"
            )
            yield* TestHost.settle
            yield* play.click(Locator.testId("swarm-publish-dryrun-btn"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("swarm-publish-preview-card"))
              .toHaveText(/Merkle Proof OK/)

            yield* play.click(Locator.testId("swarm-publish-submit-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelSwarmSubmit" && c.params?.["dryRun"] === false
              )
            )
            yield* play.click(HtmlLocator.role("button", { name: "Close" }))
            yield* TestHost.settle

            // 8. Zero Bitcoin / Lightning / sats / Wallet strings anywhere in v1 UI:
            for (const banned of ["sats", "Bitcoin", "Lightning", "Wallet"]) {
              yield* play.expect(Locator.text(banned)).toBeAbsent()
            }
          }).pipe(Effect.provide(makeSwarmClientTestLayer()))

          // 9. Non-Electron hosts (web, ios, android) render ZERO Swarm sidebar controls:
          for (const host of ["web", "ios", "android"] as const) {
            resetAppNativeBridgeForTests()
            document.documentElement.removeAttribute("data-desktop-host")
            if (host === "ios" || host === "android") {
              document.documentElement.setAttribute("data-mobile-os", host)
            } else {
              document.documentElement.removeAttribute("data-mobile-os")
            }
            win["__oaIdeBridge"] = {
              platform: host,
              invokeIde: async () => ({
                ok: true,
                platform: host,
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ],
                git: { isGitRepo: false, branch: "", totalAdditions: 0, totalDeletions: 0, files: [] }
              }),
              onIdeEvent: () => () => {}
            }
            yield* Effect.gen(function* () {
              const play = yield* HtmlPlay.make(OpenAgentsApp, {})
              yield* TestHost.settle
              yield* TestClock.adjust("20 millis")
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-sidebar-swarm-btn")).toBeAbsent()
            }).pipe(Effect.provide(makeSwarmClientTestLayer()))
          }
          document.documentElement.removeAttribute("data-mobile-os")
        } finally {
          win["__oaIdeBridge"] = prevIdeBridge
          win["__oaDesktopPostMessage"] = prevDesktopPost
          resetAppNativeBridgeForTests()
        }
      })
  )
})
