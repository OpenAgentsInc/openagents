// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { computeDataflowGraphLayout, DATAFLOW_GRAPH_SCHEMA_VERSION } from "@openagentsinc/ui"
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
import {
  computeReadyHostedModelIds,
  PSIONIC_DEEPSEEK_V41_TPU_MODEL,
  PSIONIC_INKLING_2_MINI_MODEL,
  PSIONIC_QWEN4_TEE_MODEL,
  PSIONIC_QWEN4_TPU_MODEL,
  resolveReadyHostedModels
} from "../client/pages/projectUiShared.ts"
import { mountStatusVizScene, STATUS_VIZ_VRAM_BUDGET_BYTES } from "../client/status-viz/scene.ts"
import {
  projectStatusSnapshotToDataflowGraph,
  renderStatusVectorGraph
} from "../client/status-viz/StatusVectorGraph.ts"
import {
  StatusTelemetryService,
  StatusTelemetryServiceLive
} from "../server/StatusTelemetryService.ts"
import { formatRelativeStaleAge } from "../client/pages/StatusPage.ts"
import { ConvexAdminClient } from "../server/ConvexAdminClient.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { Layer } from "effect"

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
          width: 160,
          height: 100,
          vramBudgetBytes: STATUS_VIZ_VRAM_BUDGET_BYTES
        })
      }
    )

    expect(reportedBackend).toBe("headless")
    expect(scene.backend).toBe("headless")

    scene.setSelectedNode(snapshot.devices[1]!.nodeId)
    scene.setBookmark(2)
    for (let i = 0; i < 4; i += 1) {
      await scene.renderOnce(1 / 60)
    }

    expect(scene.getVramBytes()).toBeLessThan(STATUS_VIZ_VRAM_BUDGET_BYTES)

    scene.updateSnapshot(snapshot, snapshot.devices[2]!.nodeId)
    scene.setFrozen(true)
    await scene.renderOnce(1 / 60)
    await scene.dispose()
  })

  it("projects StatusSnapshot into @openagentsinc/ui DataflowGraph with nested plane containers and truthful flow (#14697)", async () => {
    const snapshot = makeTestSnapshot()
    const spec = projectStatusSnapshotToDataflowGraph(snapshot)
    expect(spec.schemaVersion).toBe(DATAFLOW_GRAPH_SCHEMA_VERSION)

    // 6 surfaces + 1 router + 4 plane containers + 4 nested devices = 15 units
    expect(spec.units).toHaveLength(15)
    const planeContainers = spec.units.filter((u) => u.kind === "composite")
    expect(planeContainers).toHaveLength(4)

    for (const dev of snapshot.devices) {
      const unit = spec.units.find((u) => u.id === dev.nodeId)
      expect(unit?.parent).toBe(`plane:${dev.plane}`)
      expect(unit?.testId).toBe(`status-vector-node-${dev.nodeId}`)
    }

    const spillover = spec.links.find((l) => l.id === "link-spillover-p2-p3")
    expect(spillover?.feedback).toBe(true)

    const layout = computeDataflowGraphLayout(spec)
    expect(layout.containers).toHaveLength(4)
    expect(layout.width).toBeGreaterThan(500)

    const Msg = UiSchema.TaggedEnum({ Noop: {} })
    const Harness = Html.component({
      name: "StatusVectorDataflowHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: Msg,
      restore: false
    }).make({
      init: () => ({}),
      update: { Noop: ($) => $.model },
      view: (h) =>
        renderStatusVectorGraph(h, {
          snapshot,
          selectedNodeId: snapshot.devices[1]!.nodeId,
          activeSurfaceFilter: null,
          onSelectDevice: () => Msg.Noop(),
          onSelectSurface: () => Msg.Noop()
        })
    })
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain('data-testid="status-vector-svg"')
    expect(html).toContain(`data-testid="status-vector-node-${snapshot.devices[1]!.nodeId}"`)
  })

  it("model picker exposes ONLY models backed by online serving nodes", () => {
    const fullSnap = makeTestSnapshot()
    const bothIds = computeReadyHostedModelIds(fullSnap)
    expect(bothIds).toEqual([PSIONIC_QWEN4_TEE_MODEL, PSIONIC_QWEN4_TPU_MODEL])
    expect(resolveReadyHostedModels(bothIds).map((m) => m.id)).toEqual([
      PSIONIC_QWEN4_TEE_MODEL,
      PSIONIC_QWEN4_TPU_MODEL
    ])

    const teeOnlySnap: StatusSnapshot = {
      ...fullSnap,
      devices: fullSnap.devices.filter((d) => d.plane !== 2)
    }
    const teeOnlyIds = computeReadyHostedModelIds(teeOnlySnap)
    expect(teeOnlyIds).toEqual([PSIONIC_QWEN4_TEE_MODEL])
    expect(resolveReadyHostedModels(teeOnlyIds).map((m) => m.id)).toEqual([
      PSIONIC_QWEN4_TEE_MODEL
    ])

    const withInklingSnap: StatusSnapshot = {
      ...fullSnap,
      devices: [
        ...fullSnap.devices,
        sanitizeStatusNodeForPublic({
          plane: 1,
          ordinal: 2,
          archetype: "cloud",
          hardwareClass: "H100 SXM5 CC",
          rawRegion: "us-east",
          privacyTier: "tee",
          atLevel: 4,
          modelFamily: "inkling2_mini",
          warmLoraCount: 2,
          online: true,
          healthy: true,
          activeSlots: 0,
          maxSlots: 4,
          queueDepth: 0,
          totalTps: 0,
          prefillTps: 0,
          decodeTps: 0,
          p95TtftMs: null,
          p99ItlMs: null,
          gpuUtilPct: null,
          memFreePct: 18,
          diskFreeGb: null,
          waking: false,
          draining: false,
          strikes: 0,
          lastHeartbeatMs: fullSnap.generatedAtMs - 1_000
        })
      ]
    }
    const allThreeIds = computeReadyHostedModelIds(withInklingSnap)
    expect(allThreeIds).toEqual([
      PSIONIC_QWEN4_TEE_MODEL,
      PSIONIC_QWEN4_TPU_MODEL,
      PSIONIC_INKLING_2_MINI_MODEL
    ])
    expect(resolveReadyHostedModels(allThreeIds).map((m) => m.id)).toEqual([
      PSIONIC_QWEN4_TEE_MODEL,
      PSIONIC_QWEN4_TPU_MODEL,
      PSIONIC_INKLING_2_MINI_MODEL
    ])

    const withDeepseekSnap: StatusSnapshot = {
      ...withInklingSnap,
      devices: [
        ...withInklingSnap.devices,
        sanitizeStatusNodeForPublic({
          plane: 2,
          ordinal: 2,
          archetype: "cloud",
          hardwareClass: "TPU v5p-8",
          rawRegion: "us-east",
          privacyTier: "bare-metal",
          atLevel: 1,
          modelFamily: "deepseek_v41",
          warmLoraCount: 0,
          online: true,
          healthy: true,
          activeSlots: 1,
          maxSlots: 4,
          queueDepth: 0,
          totalTps: 120,
          prefillTps: 60,
          decodeTps: 60,
          p95TtftMs: 140,
          p99ItlMs: 16,
          gpuUtilPct: null,
          memFreePct: 52,
          diskFreeGb: null,
          waking: false,
          draining: false,
          strikes: 0,
          lastHeartbeatMs: fullSnap.generatedAtMs - 1_000
        })
      ]
    }
    const allFourIds = computeReadyHostedModelIds(withDeepseekSnap)
    expect(allFourIds).toEqual([
      PSIONIC_QWEN4_TEE_MODEL,
      PSIONIC_QWEN4_TPU_MODEL,
      PSIONIC_DEEPSEEK_V41_TPU_MODEL,
      PSIONIC_INKLING_2_MINI_MODEL
    ])
    expect(resolveReadyHostedModels(allFourIds).map((m) => m.id)).toEqual([
      PSIONIC_QWEN4_TEE_MODEL,
      PSIONIC_QWEN4_TPU_MODEL,
      PSIONIC_DEEPSEEK_V41_TPU_MODEL,
      PSIONIC_INKLING_2_MINI_MODEL
    ])

    const noneSnap: StatusSnapshot = {
      ...fullSnap,
      devices: fullSnap.devices.map((d) => ({ ...d, online: false }))
    }
    expect(computeReadyHostedModelIds(noneSnap)).toEqual([])
    expect(resolveReadyHostedModels([])).toEqual([])
    expect(resolveReadyHostedModels(null)).toEqual([])
  })

  it("ignores offline 11-day-old devices when computing global telemetry freshness", async () => {
    const nowMs = Date.now()
    const elevenDaysAgoMs = nowMs - 971_316 * 1000
    const mockConvex = Layer.succeed(ConvexAdminClient, {
      url: "https://convex.test",
      query: (fn: string) => {
        if (fn === "mesh:listFleetBackendHealthInternal") {
          return Effect.succeed([
            {
              backendId: "tee-h100-us-1",
              healthy: true,
              activeSlots: 1,
              maxSlots: 8,
              queueDepth: 0,
              checkedAtMs: nowMs - 1_500
            },
            {
              backendId: "retired-gpu-old",
              healthy: false,
              activeSlots: 0,
              maxSlots: 8,
              queueDepth: 0,
              checkedAtMs: elevenDaysAgoMs
            }
          ])
        }
        if (fn === "mesh:getFleetTcoWakeupStateInternal") {
          return Effect.succeed(null)
        }
        return Effect.succeed([])
      },
      mutation: () => Effect.succeed(null),
      action: () => Effect.succeed(null)
    } as never)

    const mockDesktopHub = Layer.succeed(DesktopHostHub, {
      listAllHostsSnapshot: () =>
        Effect.succeed([
          {
            accountId: "acct_1",
            host: {
              hostId: "host_online",
              label: "Active Mac",
              platform: "darwin",
              online: true,
              lastSeenMs: nowMs - 48_000,
              capabilities: []
            }
          },
          {
            accountId: "acct_1",
            host: {
              hostId: "host_old_offline",
              label: "Old Laptop",
              platform: "darwin",
              online: false,
              lastSeenMs: elevenDaysAgoMs,
              capabilities: []
            }
          }
        ])
    } as never)

    const prevFixture = process.env["OA_STATUS_DEV_FIXTURE"]
    delete process.env["OA_STATUS_DEV_FIXTURE"]
    try {
      const snap = await Effect.runPromise(
        Effect.gen(function* () {
          const svc = yield* StatusTelemetryService
          return yield* svc.getSnapshot({ window: "live", viewerAccountId: null })
        }).pipe(
          Effect.provide(
            StatusTelemetryServiceLive.pipe(Layer.provide(Layer.merge(mockConvex, mockDesktopHub)))
          )
        )
      )
      expect(snap.dataFreshness.stale).toBe(false)
      expect(snap.dataFreshness.oldestSourceAgeMs).toBeLessThan(10_000)
      expect(snap.posture).not.toBe("stale")
      expect(snap.totals.devicesOnline).toBe(2)
      expect(snap.totals.devicesTotal).toBe(4)
    } finally {
      if (prevFixture !== undefined) process.env["OA_STATUS_DEV_FIXTURE"] = prevFixture
    }

    expect(formatRelativeStaleAge(12_000)).toBe("12s ago")
    expect(formatRelativeStaleAge(240_000)).toBe("4m ago")
    expect(formatRelativeStaleAge(7_200_000)).toBe("2h ago")
    expect(formatRelativeStaleAge(971_316_000)).toBe("11d ago")
  })
})
