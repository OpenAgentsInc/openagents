import { describe, expect, it } from "vitest"
import {
  buildStatusConduits,
  classifyDevicePressure,
  computeNetworkPosture,
  computeRecommendedDeltaSlots,
  computeUtilizationBps,
  sanitizeStatusNodeForPublic,
  summarizePlaneProvisioning,
  type StatusDeviceNode
} from "./status.ts"

const makeBaseDevice = (overrides: Partial<Parameters<typeof sanitizeStatusNodeForPublic>[0]> = {}): StatusDeviceNode =>
  sanitizeStatusNodeForPublic({
    plane: 1,
    ordinal: 1,
    archetype: "cloud",
    hardwareClass: "H100 SXM5 CC",
    rawRegion: "us-central1-a",
    privacyTier: "tee",
    atLevel: 4,
    modelFamily: "qwen4",
    warmLoraCount: 2,
    online: true,
    healthy: true,
    activeSlots: 12,
    maxSlots: 32,
    queueDepth: 0,
    totalTps: 1_850,
    prefillTps: 1_100,
    decodeTps: 750,
    p95TtftMs: 390,
    p99ItlMs: 18,
    gpuUtilPct: 48,
    memFreePct: 42,
    diskFreeGb: 240,
    waking: false,
    draining: false,
    strikes: 0,
    lastHeartbeatMs: 1_700_000_000_000,
    ...overrides
  })

describe("status deterministic pressure & provisioning scoring", () => {
  it("handles zero maxSlots safely without NaN", () => {
    expect(computeUtilizationBps(0, 0)).toBe(0)
    expect(computeUtilizationBps(3, 0)).toBe(10_000)
    expect(computeRecommendedDeltaSlots(0, 0, 0)).toBe(0)
    expect(computeRecommendedDeltaSlots(28, 10, 32)).toBeGreaterThan(0)
  })

  it("classifies offline, degraded, overwhelmed, warming, under-provisioned, balanced, and underutilized deterministically", () => {
    expect(
      classifyDevicePressure({
        online: false,
        healthy: true,
        activeSlots: 10,
        maxSlots: 32,
        queueDepth: 0,
        p95TtftMs: 200,
        p99ItlMs: 15,
        waking: false,
        draining: false,
        strikes: 0,
        gpuUtilPct: 0,
        memFreePct: 50,
        diskFreeGb: 100
      }).pressure
    ).toBe("offline")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 4,
        maxSlots: 32,
        queueDepth: 0,
        p95TtftMs: 200,
        p99ItlMs: 15,
        waking: false,
        draining: false,
        strikes: 2,
        gpuUtilPct: 15,
        memFreePct: 50,
        diskFreeGb: 100
      }).pressure
    ).toBe("degraded")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 31,
        maxSlots: 32,
        queueDepth: 11,
        p95TtftMs: 420,
        p99ItlMs: 20,
        waking: false,
        draining: false,
        strikes: 0,
        gpuUtilPct: 96,
        memFreePct: 35,
        diskFreeGb: 100
      }).pressure
    ).toBe("overwhelmed")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 10,
        maxSlots: 32,
        queueDepth: 0,
        p95TtftMs: 3_400,
        p99ItlMs: 20,
        waking: false,
        draining: false,
        strikes: 0,
        gpuUtilPct: 40,
        memFreePct: 40,
        diskFreeGb: 100
      }).pressure
    ).toBe("overwhelmed")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 12,
        maxSlots: 32,
        queueDepth: 1,
        p95TtftMs: 300,
        p99ItlMs: 18,
        waking: true,
        draining: false,
        strikes: 0,
        gpuUtilPct: 45,
        memFreePct: 40,
        diskFreeGb: 100
      }).pressure
    ).toBe("warming")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 26,
        maxSlots: 32,
        queueDepth: 4,
        p95TtftMs: 780,
        p99ItlMs: 22,
        waking: false,
        draining: false,
        strikes: 0,
        gpuUtilPct: 80,
        memFreePct: 40,
        diskFreeGb: 100
      }).pressure
    ).toBe("under_provisioned")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 12,
        maxSlots: 32,
        queueDepth: 0,
        p95TtftMs: 360,
        p99ItlMs: 16,
        waking: false,
        draining: false,
        strikes: 0,
        gpuUtilPct: 42,
        memFreePct: 50,
        diskFreeGb: 100
      }).pressure
    ).toBe("balanced")

    expect(
      classifyDevicePressure({
        online: true,
        healthy: true,
        activeSlots: 2,
        maxSlots: 32,
        queueDepth: 0,
        p95TtftMs: 240,
        p99ItlMs: 12,
        waking: false,
        draining: false,
        strikes: 0,
        gpuUtilPct: 8,
        memFreePct: 75,
        diskFreeGb: 100
      }).pressure
    ).toBe("underutilized")
  })

  it("identifies under-provisioned planes with recommended slot deltas and computes posture", () => {
    const busyTpu = makeBaseDevice({
      plane: 2,
      ordinal: 1,
      hardwareClass: "TPU v5litepod-8",
      activeSlots: 104,
      maxSlots: 128,
      queueDepth: 5,
      p95TtftMs: 920
    })
    const plane = summarizePlaneProvisioning({
      plane: 2,
      devices: [busyTpu],
      wakeupArmed: true,
      burstDecision: "wake_pylons_first",
      verifiedWarmPylons: 4
    })
    expect(plane.provisioning).toBe("under_provisioned")
    expect(plane.recommendedDeltaSlots).toBeGreaterThan(0)

    const posture = computeNetworkPosture({
      stale: false,
      planes: [plane],
      devicesOverwhelmed: 0,
      devicesDegraded: 0,
      devicesOnline: 1,
      wakeupArmed: true
    })
    expect(posture.posture).toBe("elevated_pressure")
  })

  it("redacts private labels, raw regions, and account identifiers for public visitors while allowing owner overlay", () => {
    const publicNode = sanitizeStatusNodeForPublic({
      plane: 0,
      ordinal: 3,
      archetype: "unified",
      hardwareClass: "Apple Silicon",
      rawRegion: "100.88.12.4",
      privacyTier: "private",
      atLevel: null,
      modelFamily: "qwen4",
      warmLoraCount: 1,
      online: true,
      healthy: true,
      activeSlots: 2,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: 145,
      prefillTps: 90,
      decodeTps: 55,
      p95TtftMs: 180,
      p99ItlMs: 11,
      gpuUtilPct: 35,
      memFreePct: 48,
      diskFreeGb: 312,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: 1_700_000_000_000,
      ownerAccountId: "acct_secret_user_1",
      privateLabel: "Chris-Mac-Studio.local",
      viewerAccountId: null
    })

    const serialized = JSON.stringify(publicNode).toLowerCase()
    expect(publicNode.ownedByViewer).toBe(false)
    expect(serialized).not.toContain("chris-mac-studio")
    expect(serialized).not.toContain("acct_secret_user_1")
    expect(serialized).not.toContain("100.88.12.4")
    expect(serialized).not.toContain("sats")
    expect(serialized).not.toContain("bitcoin")

    const ownedNode = sanitizeStatusNodeForPublic({
      plane: 0,
      ordinal: 3,
      archetype: "unified",
      hardwareClass: "Apple Silicon",
      rawRegion: "local",
      privacyTier: "private",
      atLevel: null,
      modelFamily: "qwen4",
      warmLoraCount: 1,
      online: true,
      healthy: true,
      activeSlots: 2,
      maxSlots: 8,
      queueDepth: 0,
      totalTps: 145,
      prefillTps: 90,
      decodeTps: 55,
      p95TtftMs: 180,
      p99ItlMs: 11,
      gpuUtilPct: 35,
      memFreePct: 48,
      diskFreeGb: 312,
      waking: false,
      draining: false,
      strikes: 0,
      lastHeartbeatMs: 1_700_000_000_000,
      ownerAccountId: "acct_secret_user_1",
      privateLabel: "Mac Studio",
      viewerAccountId: "acct_secret_user_1"
    })
    expect(ownedNode.ownedByViewer).toBe(true)
    expect(ownedNode.label).toBe("Mac Studio")
  })

  it("builds spillover conduits when wakeup is armed", () => {
    const dev = makeBaseDevice({ plane: 2, ordinal: 1 })
    const plane = summarizePlaneProvisioning({
      plane: 2,
      devices: [dev],
      wakeupArmed: true,
      burstDecision: "wake_pylons_first",
      verifiedWarmPylons: 2
    })
    const conduits = buildStatusConduits({
      surfaces: [
        {
          surface: "api",
          label: "API",
          totalTps: 2_400,
          prefillTps: 1_500,
          decodeTps: 900,
          shareBps: 10_000,
          activeRequests: 12,
          spark: [1_800, 2_100, 2_400]
        }
      ],
      planes: [plane],
      devices: [dev],
      wakeupArmed: true
    })
    expect(conduits.some((c) => c.kind === "spillover")).toBe(true)
    expect(conduits.some((c) => c.kind === "ingress_to_router" && c.state === "active")).toBe(true)
  })
})
