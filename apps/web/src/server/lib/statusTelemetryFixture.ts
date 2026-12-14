/**
 * Deterministic local-dev fixture & window helpers for `StatusTelemetryService` (`openagents#14690`).
 * Strictly gated behind `OA_DEV_SEED_FIXTURE=1` in non-production environments without Convex.
 */
import {
  buildStatusConduits,
  computeNetworkPosture,
  sanitizeStatusNodeForPublic,
  STATUS_MODEL_FAMILIES,
  STATUS_MODEL_LABELS,
  STATUS_SNAPSHOT_SCHEMA_VERSION,
  STATUS_SURFACE_LABELS,
  summarizePlaneProvisioning,
  type ModelFamilyThroughput,
  type RawStatusDeviceInput,
  type StatusSnapshot,
  type StatusSurface,
  type StatusWakeupSummary,
  type StatusWindow,
  type SurfaceThroughput,
  type ThroughputPoint
} from "@openagentsinc/shared/status.ts"

export const computeMedian = (values: ReadonlyArray<number>): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? Math.round(sorted[mid]!)
    : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2)
}

export const windowPointSpec = (
  window: StatusWindow
): { readonly stepMs: number; readonly count: number } => {
  switch (window) {
    case "15m":
      return { stepMs: 30_000, count: 30 }
    case "1h":
      return { stepMs: 120_000, count: 30 }
    case "24h":
      return { stepMs: 2_880_000, count: 30 }
    case "live":
    default:
      return { stepMs: 10_000, count: 30 }
  }
}

export const buildDevFixtureSnapshot = (
  nowMs: number,
  window: StatusWindow,
  viewerAccountId: string | null
): StatusSnapshot => {
  const phase = (nowMs / 1000) * 0.35
  const waveA = 1 + Math.sin(phase) * 0.14
  const waveB = 1 + Math.cos(phase * 0.7) * 0.12
  const waveC = 1 + Math.sin(phase * 1.15 + 1.2) * 0.18

  const rawDevices: ReadonlyArray<RawStatusDeviceInput> = [
    {
      plane: 0,
      ordinal: 1,
      archetype: "unified",
      hardwareClass: "Apple M4 Max",
      rawRegion: "local",
      privacyTier: "private",
      atLevel: null,
      modelFamily: "qwen4",
      warmLoraCount: 2,
      online: true,
      healthy: true,
      activeSlots: 3,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: Math.round(142 * waveA),
      prefillTps: Math.round(92 * waveA),
      decodeTps: Math.round(50 * waveA),
      p95TtftMs: 165,
      p99ItlMs: 11,
      gpuUtilPct: 44,
      memFreePct: 48,
      diskFreeGb: 318,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 3_000,
      ownerAccountId: viewerAccountId ?? "dev_local",
      privateLabel: "Mac Studio",
      viewerAccountId
    },
    {
      plane: 0,
      ordinal: 2,
      archetype: "gpu",
      hardwareClass: "RTX 5090 Local",
      rawRegion: "local",
      privacyTier: "private",
      atLevel: null,
      modelFamily: "inkling2_mini",
      warmLoraCount: 3,
      online: true,
      healthy: true,
      activeSlots: 7,
      maxSlots: 8,
      queueDepth: 4,
      totalTps: Math.round(310 * waveB),
      prefillTps: Math.round(195 * waveB),
      decodeTps: Math.round(115 * waveB),
      p95TtftMs: 1_940,
      p99ItlMs: 24,
      gpuUtilPct: 86,
      memFreePct: 19,
      diskFreeGb: 184,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 4_000,
      viewerAccountId
    },
    {
      plane: 0,
      ordinal: 3,
      archetype: "unified",
      hardwareClass: "Apple M3 Ultra",
      rawRegion: "local",
      privacyTier: "private",
      atLevel: null,
      modelFamily: "qwen4",
      warmLoraCount: 1,
      online: true,
      healthy: true,
      activeSlots: 1,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: Math.round(78 * waveC),
      prefillTps: Math.round(52 * waveC),
      decodeTps: Math.round(26 * waveC),
      p95TtftMs: 140,
      p99ItlMs: 9,
      gpuUtilPct: 12,
      memFreePct: 72,
      diskFreeGb: 512,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 6_000,
      viewerAccountId
    },
    {
      plane: 1,
      ordinal: 1,
      archetype: "cloud",
      hardwareClass: "H100 SXM5 CC",
      rawRegion: "us-central",
      privacyTier: "tee",
      atLevel: 4,
      modelFamily: "qwen4",
      warmLoraCount: 6,
      online: true,
      healthy: true,
      activeSlots: 30,
      maxSlots: 32,
      queueDepth: 11,
      totalTps: Math.round(3_420 * waveA),
      prefillTps: Math.round(2_180 * waveA),
      decodeTps: Math.round(1_240 * waveA),
      p95TtftMs: 3_240,
      p99ItlMs: 42,
      gpuUtilPct: 97,
      memFreePct: 14,
      diskFreeGb: 410,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 2_000,
      viewerAccountId
    },
    {
      plane: 1,
      ordinal: 2,
      archetype: "cloud",
      hardwareClass: "RTX PRO 6000 CC",
      rawRegion: "us-east",
      privacyTier: "tee",
      atLevel: 4,
      modelFamily: "qwen4",
      warmLoraCount: 4,
      online: true,
      healthy: true,
      activeSlots: 25,
      maxSlots: 32,
      queueDepth: 3,
      totalTps: Math.round(2_640 * waveB),
      prefillTps: Math.round(1_690 * waveB),
      decodeTps: Math.round(950 * waveB),
      p95TtftMs: 1_120,
      p99ItlMs: 26,
      gpuUtilPct: 81,
      memFreePct: 26,
      diskFreeGb: 390,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 2_500,
      viewerAccountId
    },
    {
      plane: 1,
      ordinal: 3,
      archetype: "cloud",
      hardwareClass: "H100 SXM5 CC",
      rawRegion: "eu-west",
      privacyTier: "tee",
      atLevel: 4,
      modelFamily: "inkling2_mini",
      warmLoraCount: 2,
      online: true,
      healthy: true,
      activeSlots: 14,
      maxSlots: 32,
      queueDepth: 0,
      totalTps: Math.round(1_790 * waveC),
      prefillTps: Math.round(1_110 * waveC),
      decodeTps: Math.round(680 * waveC),
      p95TtftMs: 390,
      p99ItlMs: 17,
      gpuUtilPct: 48,
      memFreePct: 52,
      diskFreeGb: 480,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 3_100,
      viewerAccountId
    },
    {
      plane: 2,
      ordinal: 1,
      archetype: "cloud",
      hardwareClass: "TPU v5litepod-8",
      rawRegion: "us-central",
      privacyTier: "bare-metal",
      atLevel: 3,
      modelFamily: "qwen4",
      warmLoraCount: 8,
      online: true,
      healthy: true,
      activeSlots: 106,
      maxSlots: 128,
      queueDepth: 6,
      totalTps: Math.round(7_280 * waveA),
      prefillTps: Math.round(4_640 * waveA),
      decodeTps: Math.round(2_640 * waveA),
      p95TtftMs: 640,
      p99ItlMs: 21,
      gpuUtilPct: 84,
      memFreePct: 22,
      diskFreeGb: 920,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 1_500,
      viewerAccountId
    },
    {
      plane: 2,
      ordinal: 2,
      archetype: "cloud",
      hardwareClass: "TPU v6e-8 Trillium",
      rawRegion: "asia-east",
      privacyTier: "bare-metal",
      atLevel: 3,
      modelFamily: "inkling2_mini",
      warmLoraCount: 5,
      online: true,
      healthy: true,
      activeSlots: 62,
      maxSlots: 128,
      queueDepth: 1,
      totalTps: Math.round(4_910 * waveB),
      prefillTps: Math.round(3_120 * waveB),
      decodeTps: Math.round(1_790 * waveB),
      p95TtftMs: 430,
      p99ItlMs: 16,
      gpuUtilPct: 51,
      memFreePct: 47,
      diskFreeGb: 1_120,
      waking: true,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 2_000,
      viewerAccountId
    },
    {
      plane: 3,
      ordinal: 1,
      archetype: "subagent",
      hardwareClass: "Pylon 2x RTX 4090",
      rawRegion: "us-east",
      privacyTier: "hardened-os",
      atLevel: 3,
      modelFamily: "qwen4",
      warmLoraCount: 3,
      online: true,
      healthy: true,
      activeSlots: 6,
      maxSlots: 8,
      queueDepth: 1,
      totalTps: Math.round(690 * waveC),
      prefillTps: Math.round(440 * waveC),
      decodeTps: Math.round(250 * waveC),
      p95TtftMs: 480,
      p99ItlMs: 22,
      gpuUtilPct: 76,
      memFreePct: 31,
      diskFreeGb: 210,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 4_000,
      viewerAccountId
    },
    {
      plane: 3,
      ordinal: 2,
      archetype: "subagent",
      hardwareClass: "Pylon Mac Studio",
      rawRegion: "us-west",
      privacyTier: "hardened-os",
      atLevel: 2,
      modelFamily: "inkling2_mini",
      warmLoraCount: 2,
      online: true,
      healthy: true,
      activeSlots: 4,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: Math.round(415 * waveA),
      prefillTps: Math.round(260 * waveA),
      decodeTps: Math.round(155 * waveA),
      p95TtftMs: 360,
      p99ItlMs: 18,
      gpuUtilPct: 49,
      memFreePct: 54,
      diskFreeGb: 420,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 5_000,
      viewerAccountId
    },
    {
      plane: 3,
      ordinal: 3,
      archetype: "subagent",
      hardwareClass: "Pylon H200 Node",
      rawRegion: "eu-west",
      privacyTier: "bare-metal",
      atLevel: 3,
      modelFamily: "qwen4",
      warmLoraCount: 4,
      online: true,
      healthy: true,
      activeSlots: 1,
      maxSlots: 16,
      queueDepth: 0,
      totalTps: Math.round(190 * waveB),
      prefillTps: Math.round(120 * waveB),
      decodeTps: Math.round(70 * waveB),
      p95TtftMs: 280,
      p99ItlMs: 14,
      gpuUtilPct: 9,
      memFreePct: 84,
      diskFreeGb: 640,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 3_500,
      viewerAccountId
    },
    {
      plane: 3,
      ordinal: 4,
      archetype: "subagent",
      hardwareClass: "Pylon RTX 6000",
      rawRegion: "asia-east",
      privacyTier: "hardened-os",
      atLevel: 2,
      modelFamily: "inkling2_mini_base",
      warmLoraCount: 1,
      online: true,
      healthy: true,
      activeSlots: 3,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: Math.round(280 * waveC),
      prefillTps: Math.round(170 * waveC),
      decodeTps: Math.round(110 * waveC),
      p95TtftMs: 510,
      p99ItlMs: 25,
      gpuUtilPct: 38,
      memFreePct: 44,
      diskFreeGb: 7.4,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: nowMs - 7_000,
      viewerAccountId
    },
    {
      plane: 3,
      ordinal: 5,
      archetype: "cpu",
      hardwareClass: "Pylon Edge Box",
      rawRegion: "us-west",
      privacyTier: "auto",
      atLevel: 1,
      modelFamily: "inkling2_mini",
      warmLoraCount: 0,
      online: false,
      healthy: false,
      activeSlots: 0,
      maxSlots: 4,
      queueDepth: 0,
      totalTps: 0,
      prefillTps: 0,
      decodeTps: 0,
      p95TtftMs: null,
      p99ItlMs: null,
      gpuUtilPct: null,
      memFreePct: null,
      diskFreeGb: null,
      waking: false,
      draining: false,
      strikes: 3,
      lastHeartbeatMs: nowMs - 140_000,
      viewerAccountId
    }
  ]

  const devices = rawDevices.map(sanitizeStatusNodeForPublic)
  const totalDeviceTps = devices.reduce((sum, d) => sum + d.totalTps, 0)
  const totalPrefill = devices.reduce((sum, d) => sum + d.prefillTps, 0)
  const totalDecode = devices.reduce((sum, d) => sum + d.decodeTps, 0)

  const surfaceWeights: ReadonlyArray<readonly [StatusSurface, number, number]> = [
    ["api", 0.43, 64],
    ["web_chat", 0.24, 38],
    ["desktop", 0.14, 19],
    ["agents", 0.11, 22],
    ["playground", 0.05, 8],
    ["voice", 0.03, 5]
  ]

  const { stepMs, count } = windowPointSpec(window)
  const series: Array<ThroughputPoint> = []
  for (let i = count - 1; i >= 0; i -= 1) {
    const atMs = nowMs - i * stepMs
    const factor =
      0.86 + 0.16 * Math.sin(atMs / (stepMs * 2.8)) + 0.07 * Math.cos(atMs / (stepMs * 1.3))
    const ptTotal = Math.max(0, Math.round(totalDeviceTps * factor))
    const ptPrefill = Math.round(ptTotal * 0.63)
    const ptDecode = Math.max(0, ptTotal - ptPrefill)
    const ptApi = Math.round(ptTotal * 0.43)
    series.push({
      atMs,
      totalTps: ptTotal,
      prefillTps: ptPrefill,
      decodeTps: ptDecode,
      apiTps: ptApi,
      productTps: Math.max(0, ptTotal - ptApi)
    })
  }

  const surfaces: Array<SurfaceThroughput> = surfaceWeights.map(([surface, weight, reqs], idx) => {
    const sTotal = Math.round(totalDeviceTps * weight)
    const sPrefill = Math.round(totalPrefill * weight)
    const sDecode = Math.max(0, sTotal - sPrefill)
    const spark = series.slice(-12).map((pt, j) =>
      Math.max(0, Math.round(pt.totalTps * weight * (0.92 + 0.14 * Math.sin((j + idx) * 0.7))))
    )
    return {
      surface,
      label: STATUS_SURFACE_LABELS[surface],
      totalTps: sTotal,
      prefillTps: sPrefill,
      decodeTps: sDecode,
      shareBps: Math.round(weight * 10_000),
      activeRequests: reqs,
      spark
    }
  })

  const models: Array<ModelFamilyThroughput> = STATUS_MODEL_FAMILIES.map((family) => {
    const matching = devices.filter((d) => d.online && d.modelFamily === family)
    const tps =
      family === "routed_external"
        ? Math.round(totalDeviceTps * 0.06)
        : matching.reduce((acc, d) => acc + d.totalTps, 0)
    const activeSlots = matching.reduce((acc, d) => acc + d.activeSlots, 0)
    const maxSlots = matching.reduce((acc, d) => acc + d.maxSlots, 0)
    const ttfts = matching
      .map((d) => d.p95TtftMs)
      .filter((v): v is number => typeof v === "number")
    return {
      modelFamily: family,
      label: STATUS_MODEL_LABELS[family],
      totalTps: tps,
      activeSlots,
      maxSlots,
      medianTtftMs: computeMedian(ttfts)
    }
  })

  const wakeup: StatusWakeupSummary = {
    armed: true,
    lastAction: "armed_hold",
    burstDecision: "wake_pylons_first",
    tpuOverflowPct: 80,
    verifiedWarmPylons: devices.filter((d) => d.plane === 3 && d.online).length,
    updatedAtMs: nowMs - 2_000
  }

  const planes = ([0, 1, 2, 3] as const).map((plane) =>
    summarizePlaneProvisioning({
      plane,
      devices: devices.filter((d) => d.plane === plane),
      wakeupArmed: wakeup.armed,
      burstDecision: wakeup.burstDecision,
      verifiedWarmPylons: wakeup.verifiedWarmPylons
    })
  )

  const onlineDevices = devices.filter((d) => d.online)
  const devicesOverwhelmed = onlineDevices.filter((d) => d.pressure === "overwhelmed").length
  const devicesUnderProvisioned = onlineDevices.filter(
    (d) => d.pressure === "under_provisioned"
  ).length
  const devicesDegraded = onlineDevices.filter((d) => d.pressure === "degraded").length
  const apiTps = surfaces.find((s) => s.surface === "api")?.totalTps ?? 0
  const productTps = Math.max(0, totalDeviceTps - apiTps)

  const { posture, headline } = computeNetworkPosture({
    stale: false,
    planes,
    devicesOverwhelmed,
    devicesDegraded,
    devicesOnline: onlineDevices.length,
    wakeupArmed: wakeup.armed
  })

  return {
    schemaVersion: STATUS_SNAPSHOT_SCHEMA_VERSION,
    generatedAtMs: nowMs,
    window,
    dataSource: "dev_fixture",
    posture,
    postureHeadline: headline,
    dataFreshness: {
      stale: false,
      oldestSourceAgeMs: 2_000,
      degradedSources: []
    },
    totals: {
      totalTps: totalDeviceTps,
      prefillTps: totalPrefill,
      decodeTps: totalDecode,
      apiTps,
      productTps,
      devicesOnline: onlineDevices.length,
      devicesTotal: devices.length,
      devicesOverwhelmed,
      devicesUnderProvisioned,
      devicesDegraded,
      activeSlots: onlineDevices.reduce((sum, d) => sum + d.activeSlots, 0),
      maxSlots: onlineDevices.reduce((sum, d) => sum + d.maxSlots, 0),
      queueDepth: onlineDevices.reduce((sum, d) => sum + d.queueDepth, 0),
      medianTtftMs: computeMedian(
        onlineDevices.map((d) => d.p95TtftMs).filter((v): v is number => typeof v === "number")
      )
    },
    wakeup,
    surfaces,
    models,
    planes,
    devices,
    conduits: buildStatusConduits({
      surfaces,
      planes,
      devices,
      wakeupArmed: wakeup.armed
    }),
    series
  }
}
