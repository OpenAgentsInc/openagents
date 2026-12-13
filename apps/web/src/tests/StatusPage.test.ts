// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { NativeHeadlessGpuLayer } from "@openagentsinc/effect-3d"
import {
  buildStatusConduits,
  sanitizeStatusNodeForPublic,
  STATUS_SNAPSHOT_SCHEMA_VERSION,
  STATUS_SURFACE_LABELS,
  STATUS_SURFACES,
  summarizePlaneProvisioning,
  type StatusSnapshot
} from "@openagentsinc/shared/status.ts"
import { mountStatusVizScene, STATUS_VIZ_VRAM_BUDGET_BYTES } from "../client/status-viz/scene.ts"
import {
  StatusTelemetryService,
  StatusTelemetryServiceLive
} from "../server/StatusTelemetryService.ts"

const makeTestSnapshot = (): StatusSnapshot => {
  const nowMs = 1_750_000_000_000
  const devices = [
    sanitizeStatusNodeForPublic({
      plane: 0,
      ordinal: 1,
      archetype: "unified",
      hardwareClass: "Apple M4 Max",
      rawRegion: "local",
      privacyTier: "private",
      atLevel: null,
      modelFamily: "qwen4",
      warmLoraCount: 1,
      online: true,
      healthy: true,
      activeSlots: 3,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: 150,
      prefillTps: 90,
      decodeTps: 60,
      p95TtftMs: 180,
      p99ItlMs: 12,
      gpuUtilPct: 40,
      memFreePct: 50,
      diskFreeGb: 200,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 2_000
    }),
    sanitizeStatusNodeForPublic({
      plane: 1,
      ordinal: 1,
      archetype: "cloud",
      hardwareClass: "H100 SXM5 CC",
      rawRegion: "us-central",
      privacyTier: "tee",
      atLevel: 4,
      modelFamily: "qwen4",
      warmLoraCount: 4,
      online: true,
      healthy: true,
      activeSlots: 31,
      maxSlots: 32,
      queueDepth: 10,
      totalTps: 3_200,
      prefillTps: 2_000,
      decodeTps: 1_200,
      p95TtftMs: 3_300,
      p99ItlMs: 42,
      gpuUtilPct: 97,
      memFreePct: 12,
      diskFreeGb: 400,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 1_500
    }),
    sanitizeStatusNodeForPublic({
      plane: 2,
      ordinal: 1,
      archetype: "cloud",
      hardwareClass: "TPU v5litepod-8",
      rawRegion: "us-central",
      privacyTier: "bare-metal",
      atLevel: 3,
      modelFamily: "qwen4",
      warmLoraCount: 5,
      online: true,
      healthy: true,
      activeSlots: 102,
      maxSlots: 128,
      queueDepth: 5,
      totalTps: 6_800,
      prefillTps: 4_300,
      decodeTps: 2_500,
      p95TtftMs: 620,
      p99ItlMs: 19,
      gpuUtilPct: 82,
      memFreePct: 24,
      diskFreeGb: 800,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 1_000
    }),
    sanitizeStatusNodeForPublic({
      plane: 3,
      ordinal: 1,
      archetype: "subagent",
      hardwareClass: "Verified Pylon",
      rawRegion: "us-east",
      privacyTier: "hardened-os",
      atLevel: 3,
      modelFamily: "inkling2_mini",
      warmLoraCount: 2,
      online: true,
      healthy: true,
      activeSlots: 2,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: 420,
      prefillTps: 260,
      decodeTps: 160,
      p95TtftMs: 410,
      p99ItlMs: 20,
      gpuUtilPct: 30,
      memFreePct: 60,
      diskFreeGb: 300,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 3_000
    })
  ]

  const surfaces = STATUS_SURFACES.map((surface, i) => ({
    surface,
    label: STATUS_SURFACE_LABELS[surface],
    totalTps: i === 0 ? 5_200 : i === 1 ? 3_100 : 560,
    prefillTps: i === 0 ? 3_200 : 1_900,
    decodeTps: i === 0 ? 2_000 : 1_200,
    shareBps: i === 0 ? 5_000 : 1_000,
    activeRequests: 12,
    spark: [1000, 1200, 1400]
  }))

  const planes = ([0, 1, 2, 3] as const).map((plane) =>
    summarizePlaneProvisioning({
      plane,
      devices: devices.filter((d) => d.plane === plane),
      wakeupArmed: true,
      burstDecision: "wake_pylons_first",
      verifiedWarmPylons: 1
    })
  )

  return {
    schemaVersion: STATUS_SNAPSHOT_SCHEMA_VERSION,
    generatedAtMs: nowMs,
    window: "live",
    dataSource: "live",
    posture: "capacity_constrained",
    postureHeadline: "Capacity constrained",
    dataFreshness: { stale: false, oldestSourceAgeMs: 2_000, degradedSources: [] },
    totals: {
      totalTps: 10_570,
      prefillTps: 6_650,
      decodeTps: 3_920,
      apiTps: 5_200,
      productTps: 5_370,
      devicesOnline: 4,
      devicesTotal: 4,
      devicesOverwhelmed: 1,
      devicesUnderProvisioned: 1,
      devicesDegraded: 0,
      activeSlots: 138,
      maxSlots: 176,
      queueDepth: 15,
      medianTtftMs: 515
    },
    wakeup: {
      armed: true,
      lastAction: "armed_hold",
      burstDecision: "wake_pylons_first",
      tpuOverflowPct: 80,
      verifiedWarmPylons: 1,
      updatedAtMs: nowMs - 1_000
    },
    surfaces,
    models: [],
    planes,
    devices,
    conduits: buildStatusConduits({ surfaces, planes, devices, wakeupArmed: true }),
    series: [
      { atMs: nowMs - 20_000, totalTps: 9_800, prefillTps: 6_000, decodeTps: 3_800, apiTps: 4_800, productTps: 5_000 },
      { atMs: nowMs - 10_000, totalTps: 10_200, prefillTps: 6_300, decodeTps: 3_900, apiTps: 5_000, productTps: 5_200 },
      { atMs: nowMs, totalTps: 10_570, prefillTps: 6_650, decodeTps: 3_920, apiTps: 5_200, productTps: 5_370 }
    ]
  }
}

describe("StatusTelemetryService & 3D StatusVizScene (#14690)", () => {
  it("records live token throughput across API and products without fabricating devices", async () => {
    const savedEnv: Record<string, string | undefined> = {}
    const envKeys = [
      "OA_DEV_SEED_FIXTURE",
      "OA_CONFIDENTIAL_QWEN4_URL",
      "OA_CONFIDENTIAL_QWEN4_URLS",
      "OA_INKLING_MINI_URL",
      "OA_INKLING_MINI_URLS",
      "PSIONIC_INKLING_MINI_URL",
      "PSIONIC_INKLING_MINI_URLS",
      "OA_INKLING_BASE_URL",
      "OA_INKLING_BASE_URLS",
      "PSIONIC_INKLING_BASE_URL",
      "PSIONIC_INKLING_BASE_URLS",
      "PSIONIC_INKLING_FLEET_REPLICAS",
      "OA_TPU_US_URL",
      "OA_TPU_US_URLS",
      "OA_TPU_ASIA_URL",
      "OA_TPU_ASIA_URLS"
    ]
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
    try {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const svc = yield* StatusTelemetryService
          yield* svc.recordTokenSample({
            surface: "api",
            modelFamily: "qwen4",
            plane: 2,
            prefillTokens: 9_000,
            decodeTokens: 3_000
          })
          yield* svc.recordTokenSample({
            surface: "web_chat",
            modelFamily: "inkling2_mini",
            plane: 1,
            prefillTokens: 3_000,
            decodeTokens: 3_000
          })
          return yield* svc.getSnapshot({ window: "live", viewerAccountId: "acct_test" })
        }).pipe(Effect.provide(StatusTelemetryServiceLive))
      )

      expect(result.dataSource).toBe("live")
      expect(result.totals.apiTps).toBeGreaterThanOrEqual(400)
      expect(result.totals.productTps).toBeGreaterThanOrEqual(200)
      expect(result.totals.totalTps).toBe(result.totals.apiTps + result.totals.productTps)
      expect(result.devices.length).toBe(0) // Truthful: zero synthetic devices when none are connected
      const json = JSON.stringify(result).toLowerCase()
      expect(json).not.toContain("sats")
      expect(json).not.toContain("bitcoin")
    } finally {
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val !== undefined) process.env[key] = val
        else delete process.env[key]
      }
    }
  })

  it("mounts @openagentsinc/effect-3d status scene on NativeHeadlessGpuLayer within VRAM budget and disposes cleanly", async () => {
    const snapshot = makeTestSnapshot()
    let reportedBackend: string | null = null

    const scene = await mountStatusVizScene(
      null,
      {
        onBackendReady: (backend) => {
          reportedBackend = backend
        }
      },
      {
        initialSnapshot: snapshot,
        disableRenderLoop: true,
        gpuLayer: NativeHeadlessGpuLayer({
          width: 320,
          height: 200,
          vramBudgetBytes: STATUS_VIZ_VRAM_BUDGET_BYTES
        })
      }
    )

    expect(reportedBackend).toBe("headless")
    expect(scene.backend).toBe("headless")

    scene.setSelectedNode(snapshot.devices[1]!.nodeId)
    scene.setBookmark(2)
    for (let i = 0; i < 15; i += 1) {
      await scene.renderOnce(1 / 60)
    }

    expect(scene.getVramBytes()).toBeLessThan(STATUS_VIZ_VRAM_BUDGET_BYTES)

    scene.updateSnapshot(snapshot, snapshot.devices[2]!.nodeId)
    scene.setFrozen(true)
    await scene.renderOnce(1 / 60)
    await scene.dispose()
  })
})
