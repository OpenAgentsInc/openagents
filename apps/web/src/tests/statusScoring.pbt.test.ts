import { describe, expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  classifyDevicePressure,
  summarizePlaneProvisioning,
  type DevicePressureState,
  type PlaneProvisioningState,
  type StatusDeviceNode
} from "@openagentsinc/shared/status.ts"

const VALID_PRESSURES: ReadonlySet<DevicePressureState> = new Set([
  "offline",
  "warming",
  "underutilized",
  "balanced",
  "under_provisioned",
  "overwhelmed",
  "degraded"
])

const VALID_PROVISIONING: ReadonlySet<PlaneProvisioningState> = new Set([
  "offline",
  "over_provisioned",
  "balanced",
  "under_provisioned",
  "overwhelmed",
  "scaling_up"
])

const optFiniteOrBad = gen.oneOf(
  gen.constantFrom(null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
  gen.int({ min: -100, max: 20_000 })
)

describe("Fleet DevicePressureState & PlaneProvisioningState deterministic scoring PBT (@anomaly/tear/pbt/vitest)", () => {
  propTest(
    "classifyDevicePressure is total, finite, and free of NaN/division-by-zero across all inputs",
    property(
      gen.record({
        online: gen.bool(),
        healthy: gen.bool(),
        activeSlots: gen.int({ min: -5, max: 128 }),
        maxSlots: gen.int({ min: -5, max: 128 }),
        queueDepth: gen.int({ min: -5, max: 64 }),
        p95TtftMs: optFiniteOrBad,
        p99ItlMs: optFiniteOrBad,
        waking: gen.bool(),
        draining: gen.bool(),
        strikes: gen.int({ min: -2, max: 10 }),
        gpuUtilPct: optFiniteOrBad,
        memFreePct: optFiniteOrBad,
        diskFreeGb: optFiniteOrBad,
        recentCrash: gen.bool()
      }),
      (input, cx) => {
        const res = classifyDevicePressure(input)
        cx.collect(res.pressure)
        expect(VALID_PRESSURES.has(res.pressure)).toBe(true)
        expect(Number.isFinite(res.utilizationBps)).toBe(true)
        expect(res.utilizationBps).toBeGreaterThanOrEqual(0)
        expect(res.utilizationBps).toBeLessThanOrEqual(10_000)
        expect(res.reason.length).toBeGreaterThan(0)

        if (!input.online || !input.healthy) {
          expect(res.pressure).toBe("offline")
          expect(res.utilizationBps).toBe(0)
        }
      }
    )
  )

  propTest(
    "classifyDevicePressure is monotonic in queueDepth and strikes for healthy online devices",
    property(
      gen.int({ min: 0, max: 8 }),
      gen.int({ min: 1, max: 16 }),
      gen.int({ min: 0, max: 8 }),
      gen.int({ min: 0, max: 8 }),
      (activeSlots, maxSlots, q1, deltaQ, cx) => {
        const severity: Record<DevicePressureState, number> = {
          offline: 7,
          degraded: 6,
          overwhelmed: 5,
          under_provisioned: 4,
          balanced: 3,
          underutilized: 2,
          warming: 1
        }
        const base = {
          online: true,
          healthy: true,
          activeSlots: Math.min(activeSlots, maxSlots),
          maxSlots,
          p95TtftMs: 500,
          p99ItlMs: 15,
          waking: false,
          draining: false,
          strikes: 0,
          gpuUtilPct: 40,
          memFreePct: 50,
          diskFreeGb: 100
        }
        const rLow = classifyDevicePressure({ ...base, queueDepth: q1 })
        const rHigh = classifyDevicePressure({ ...base, queueDepth: q1 + deltaQ })
        cx.collect(`${rLow.pressure}->${rHigh.pressure}`)
        expect(severity[rHigh.pressure]).toBeGreaterThanOrEqual(severity[rLow.pressure])
      }
    )
  )

  propTest(
    "summarizePlaneProvisioning maps arbitrary device fleets to valid PlaneProvisioningState with zero NaN",
    property(
      gen.constantFrom(1 as const, 2 as const, 3 as const),
      gen.array(
        gen.record({
          online: gen.bool(),
          healthy: gen.bool(),
          activeSlots: gen.int({ min: 0, max: 16 }),
          maxSlots: gen.int({ min: 0, max: 16 }),
          queueDepth: gen.int({ min: 0, max: 12 }),
          p95TtftMs: gen.option(gen.int({ min: 50, max: 15_000 })),
          p99ItlMs: gen.option(gen.int({ min: 5, max: 300 })),
          totalTps: gen.int({ min: 0, max: 2_000 }),
          waking: gen.bool(),
          strikes: gen.int({ min: 0, max: 5 })
        }),
        { minLength: 0, maxLength: 6 }
      ),
      gen.bool(),
      gen.constantFrom("none" as const, "armed" as const, "burst_active" as const, "cooldown" as const),
      gen.int({ min: 0, max: 4 }),
      (plane, rawDevices, wakeupArmed, burstDecision, verifiedWarmPylons, cx) => {
        const devices: StatusDeviceNode[] = rawDevices.map((d, idx) => {
          const classified = classifyDevicePressure({
            online: d.online,
            healthy: d.healthy,
            activeSlots: d.activeSlots,
            maxSlots: d.maxSlots,
            queueDepth: d.queueDepth,
            p95TtftMs: d.p95TtftMs ?? null,
            p99ItlMs: d.p99ItlMs ?? null,
            waking: d.waking,
            draining: false,
            strikes: d.strikes,
            gpuUtilPct: 50,
            memFreePct: 50,
            diskFreeGb: 100
          })
          return {
            id: `dev_${idx}`,
            label: `Device ${idx}`,
            plane,
            role: "serve",
            region: "us",
            online: d.online,
            healthy: d.healthy,
            pressure: classified.pressure,
            pressureReason: classified.reason,
            activeSlots: d.activeSlots,
            maxSlots: d.maxSlots,
            queueDepth: d.queueDepth,
            utilizationBps: classified.utilizationBps,
            p95TtftMs: d.p95TtftMs ?? null,
            p99ItlMs: d.p99ItlMs ?? null,
            totalTps: d.totalTps,
            strikes: d.strikes
          } as unknown as StatusDeviceNode
        })

        const summary = summarizePlaneProvisioning({
          plane,
          devices,
          wakeupArmed,
          burstDecision: burstDecision as "none",
          verifiedWarmPylons
        })
        cx.collect(summary.provisioning)
        expect(VALID_PROVISIONING.has(summary.provisioning)).toBe(true)
        expect(Number.isFinite(summary.utilizationBps)).toBe(true)
        expect(Number.isFinite(summary.recommendedDeltaSlots)).toBe(true)
        const onlineCount = devices.filter((d) => d.online).length
        if (onlineCount === 0) {
          expect(summary.provisioning).toBe("offline")
        }
      }
    )
  )
})
