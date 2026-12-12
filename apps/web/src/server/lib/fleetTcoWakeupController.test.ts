import http from "node:http"
import { describe, expect, it } from "@effect/vitest"
import { Clock, Effect, Exit } from "effect"
import { TestClock } from "effect/testing"
import { generateNostrKeypair, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { makeSwarmDualLedgerSettler } from "./swarmDualLedgerSettlement.ts"
import {
  aggregateSwarmLedgerSnapshot,
  assertUsdOnlyWebPayload,
  buildWeeklyTcoReport,
  computeEffectiveUsdMicrosPer1M,
  computeGrossMarginBps,
  computeNetPlaneSpendMicros,
  evaluateFlexStartGate,
  evaluateScaleGates,
  evaluateWakeupStep,
  findForbiddenWebCurrencyTerm,
  formatWeeklyTcoMarkdown,
  makeFleetTcoWakeupController,
  NOSTR_PYLON_WAKEUP_BEACON_KIND,
  parsePrometheusMetricsText,
  recommendTpuOverflowPct,
  TCO_GATE_BIT_G4_NETWORK_KV,
  TCO_GATE_BIT_GPU_TP_EP,
  TCO_GATE_BIT_XPYD_DISAGG,
  TCO_PLANE_0_OWNED,
  TCO_PLANE_1_CLOUD_TEE,
  TCO_PLANE_2_CLOUD_TPU,
  TCO_PLANE_3_PYLON_SWARM,
  TCO_WAKEUP_BEACON_SCHEMA,
  TCO_WEEKLY_REPORT_SCHEMA,
  verifyWakeupBeaconEvent,
  type FlexStartBurstRequest,
  type TcoPlaneTelemetryInput
} from "./fleetTcoWakeupController.ts"

const MODEL_MERKLE_ROOT = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0"

const assertStrictUsdOnly = (value: unknown): void => {
  expect(findForbiddenWebCurrencyTerm(value)).toBeNull()
}

const withLoopbackMetricsServer = (
  port: number,
  bodyRef: { text: string }
) =>
  Effect.acquireRelease(
    Effect.callback<http.Server, Error>((resume) => {
      const server = http.createServer((req, res) => {
        if (req.url === "/metrics") {
          res.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" })
          res.end(bodyRef.text)
          return
        }
        res.writeHead(404)
        res.end("not found")
      })
      server.once("error", (err) => resume(Effect.fail(err)))
      server.listen(port, "127.0.0.1", () => resume(Effect.succeed(server)))
    }),
    (server) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void))
      })
  )

const makeSampleMetricsText = (opts: {
  readonly activeSlots: number
  readonly maxSlots: number
  readonly queueDepth: number
  readonly inputTokens: number
  readonly g1CachedTokens: number
  readonly g2CachedTokens: number
  readonly outputTokens: number
  readonly ttftP99BucketMs?: number | undefined
  readonly itlP99BucketMs?: number | undefined
  readonly tpuTrainSteps?: number | undefined
}): string => {
  const ttftHigh = opts.ttftP99BucketMs ?? 800
  const itlHigh = opts.itlP99BucketMs ?? 25
  const lines = [
    "# HELP psionic_active_slots Active decode slots",
    "# TYPE psionic_active_slots gauge",
    `psionic_active_slots{backend="test"} ${opts.activeSlots}`,
    `psionic_max_slots{backend="test"} ${opts.maxSlots}`,
    `psionic_queue_depth{backend="test"} ${opts.queueDepth}`,
    `psionic_input_tokens_total{backend="test"} ${opts.inputTokens}`,
    `psionic_prefix_cache_tokens_total{backend="test",tier="g1"} ${opts.g1CachedTokens}`,
    `psionic_prefix_cache_tokens_total{backend="test",tier="g2"} ${opts.g2CachedTokens}`,
    `psionic_output_tokens_total{backend="test"} ${opts.outputTokens}`,
    `psionic_ttft_ms_bucket{backend="test",le="250"} 50`,
    `psionic_ttft_ms_bucket{backend="test",le="500"} 90`,
    `psionic_ttft_ms_bucket{backend="test",le="${ttftHigh}"} 100`,
    `psionic_ttft_ms_bucket{backend="test",le="+Inf"} 100`,
    `psionic_itl_ms_bucket{backend="test",le="10"} 50`,
    `psionic_itl_ms_bucket{backend="test",le="20"} 90`,
    `psionic_itl_ms_bucket{backend="test",le="${itlHigh}"} 100`,
    `psionic_itl_ms_bucket{backend="test",le="+Inf"} 100`
  ]
  if (opts.tpuTrainSteps !== undefined) {
    lines.push(`psionic_tpu_train_steps_total{backend="test"} ${opts.tpuTrainSteps}`)
  }
  return `${lines.join("\n")}\n`
}

const makeBaselineNodes = (opts?: {
  readonly cloudActiveSlots?: number | undefined
  readonly cloudQueueDepth?: number | undefined
  readonly p99TtftMs?: number | undefined
  readonly p99ItlMs?: number | undefined
  readonly swarmPayoutMicros?: number | undefined
}): ReadonlyArray<TcoPlaneTelemetryInput> => [
  {
    nodeId: "owner-m5-max",
    plane: "PLANE_0_OWNED",
    hardwareSku: "owned-local",
    activeHours: 168,
    grossSpendMicros: 5_000_000, // forced to $0.00 by PLANE_0 invariant
    inputUncachedTokens: 12_000_000,
    inputCachedG1Tokens: 45_000_000,
    inputCachedG2Tokens: 10_000_000,
    outputTokens: 8_000_000,
    activeSlots: 2,
    maxSlots: 8,
    queueDepth: 0,
    ttftMs: { p50Ms: 95, p90Ms: 140, p95Ms: 180, p99Ms: 240 },
    itlMs: { p50Ms: 8, p90Ms: 11, p95Ms: 13, p99Ms: 16 }
  },
  {
    nodeId: "oa-conf-h100-us-1",
    plane: "PLANE_1_CLOUD_TEE",
    hardwareSku: "h100-sxm-80gb-cc",
    activeHours: 168,
    inputUncachedTokens: 80_000_000,
    inputCachedG1Tokens: 240_000_000,
    inputCachedG2Tokens: 60_000_000,
    outputTokens: 60_000_000,
    activeSlots: opts?.cloudActiveSlots ?? 16,
    maxSlots: 32,
    queueDepth: opts?.cloudQueueDepth ?? 0,
    ttftMs: { p50Ms: 320, p90Ms: 680, p95Ms: 920, p99Ms: opts?.p99TtftMs ?? 1450 },
    itlMs: { p50Ms: 12, p90Ms: 19, p95Ms: 24, p99Ms: opts?.p99ItlMs ?? 29 }
  },
  {
    nodeId: "oa-serve-asia",
    plane: "PLANE_2_CLOUD_TPU",
    hardwareSku: "tpu-v6e-8",
    activeHours: 168,
    v2TrainingOffsetMicros: 3_180_000_000, // $3,180 training credit offset
    inputUncachedTokens: 210_000_000,
    inputCachedG1Tokens: 920_000_000,
    inputCachedG2Tokens: 310_000_000,
    outputTokens: 180_000_000,
    activeSlots: opts?.cloudActiveSlots ?? 32,
    maxSlots: 128,
    queueDepth: opts?.cloudQueueDepth ?? 0,
    ttftMs: { p50Ms: 140, p90Ms: 260, p95Ms: 340, p99Ms: opts?.p99TtftMs ?? 620 },
    itlMs: { p50Ms: 9, p90Ms: 14, p95Ms: 18, p99Ms: opts?.p99ItlMs ?? 22 },
    promotedCartridges: 4,
    cartridgeTrainingSpendMicros: 320_000_000
  },
  {
    nodeId: "pylon-swarm-pool",
    plane: "PLANE_3_PYLON_SWARM",
    hardwareSku: "pylon-swarm-node",
    activeHours: 168,
    grossSpendMicros: opts?.swarmPayoutMicros ?? 96_000_000, // $96.00 marginal payout ($0/hr idle floor)
    inputUncachedTokens: 40_000_000,
    inputCachedG1Tokens: 80_000_000,
    inputCachedG2Tokens: 20_000_000,
    outputTokens: 80_000_000,
    activeSlots: 12,
    maxSlots: 64,
    queueDepth: 0,
    ttftMs: { p50Ms: 210, p90Ms: 380, p95Ms: 460, p99Ms: 560 },
    itlMs: { p50Ms: 11, p90Ms: 16, p95Ms: 20, p99Ms: 26 },
    promotedCartridges: 2,
    cartridgeTrainingSpendMicros: 28_000_000
  }
]

describe("fleetTcoWakeupController (OO-22 / IE-16 v2 — #14664)", () => {
  it("enforces exact integer USD-micros accounting, 0/0 safety, <=100% TPU offset clamp, and Scale Gates", () => {
    // PLANE_0 always $0.00
    expect(computeNetPlaneSpendMicros(TCO_PLANE_0_OWNED, 9_500_000, 1_000_000)).toBe(0)
    // PLANE_1 & PLANE_3 pass gross spend untouched
    expect(computeNetPlaneSpendMicros(TCO_PLANE_1_CLOUD_TEE, 5_230_000, 1_000_000)).toBe(5_230_000)
    expect(computeNetPlaneSpendMicros(TCO_PLANE_3_PYLON_SWARM, 0, 0)).toBe(0)
    // PLANE_2 clamps V2 DiLoCo training offset credit strictly to <= 100% of TPU gross spend
    expect(computeNetPlaneSpendMicros(TCO_PLANE_2_CLOUD_TPU, 25_920_000, 15_000_000)).toBe(10_920_000)
    expect(computeNetPlaneSpendMicros(TCO_PLANE_2_CLOUD_TPU, 25_920_000, 99_999_999)).toBe(0)

    // Division-by-zero safe + exact integer $/1M
    expect(computeEffectiveUsdMicrosPer1M(5_230_000, 0)).toBe(0)
    expect(computeEffectiveUsdMicrosPer1M(0, 0)).toBe(0)
    expect(computeEffectiveUsdMicrosPer1M(11_330_000, 6_912_000)).toBe(1_639_178)

    // Gross margin bps
    expect(computeGrossMarginBps(1_000_000, 400_000)).toBe(6000)
    expect(computeGrossMarginBps(0, 0)).toBe(0)
    expect(computeGrossMarginBps(0, 100_000)).toBe(-10_000)

    // Schmitt-trigger wakeup boundaries
    expect(
      evaluateWakeupStep({
        currentlyArmed: false,
        cloudUtilBps: 7499,
        queueDepth: 7,
        queueHighWatermark: 8,
        elapsedSinceArmedSec: 0
      })
    ).toBe("disarmed")
    expect(
      evaluateWakeupStep({
        currentlyArmed: false,
        cloudUtilBps: 7500,
        queueDepth: 0,
        queueHighWatermark: 8,
        elapsedSinceArmedSec: 0
      })
    ).toBe("armed_emit")
    expect(
      evaluateWakeupStep({
        currentlyArmed: true,
        cloudUtilBps: 1000,
        queueDepth: 0,
        queueHighWatermark: 8,
        elapsedSinceArmedSec: 179
      })
    ).toBe("armed_hold")
    expect(
      evaluateWakeupStep({
        currentlyArmed: true,
        cloudUtilBps: 5500,
        queueDepth: 7,
        queueHighWatermark: 8,
        elapsedSinceArmedSec: 180
      })
    ).toBe("disarmed")

    // SLA guardrail & overflow pct
    expect(
      recommendTpuOverflowPct({
        currentOverflowPct: 80,
        cloudUsdMicrosPer1M: 4_000_000,
        swarmUsdMicrosPer1M: 1_200_000,
        p99TtftMs: 1200,
        p99ItlMs: 25,
        verifiedWarmPylons: 4
      })
    ).toBe(75)
    expect(
      recommendTpuOverflowPct({
        currentOverflowPct: 70,
        cloudUsdMicrosPer1M: 4_000_000,
        swarmUsdMicrosPer1M: 1_200_000,
        p99TtftMs: 3001,
        p99ItlMs: 25,
        verifiedWarmPylons: 4
      })
    ).toBe(75)
    expect(
      recommendTpuOverflowPct({
        currentOverflowPct: 80,
        cloudUsdMicrosPer1M: 4_000_000,
        swarmUsdMicrosPer1M: 1_200_000,
        p99TtftMs: 900,
        p99ItlMs: 20,
        verifiedWarmPylons: 0
      })
    ).toBe(80)

    // Standby Pylon wakeup strictly precedes paid Flex-Start
    expect(
      evaluateFlexStartGate({
        wakeupAction: "armed_emit",
        elapsedSinceWakeupSec: 120,
        cloudUtilBps: 9500,
        verifiedWarmPylons: 0,
        slaBreached: true
      })
    ).toBe("wake_pylons_first")
    expect(
      evaluateFlexStartGate({
        wakeupAction: "armed_emit",
        elapsedSinceWakeupSec: 180,
        cloudUtilBps: 8500,
        verifiedWarmPylons: 0,
        slaBreached: false
      })
    ).toBe("provision_flex_start")

    // Scale gates
    const gates = evaluateScaleGates({
      dailyTotalTokens: 150_000_000,
      largestModelParamsB: 120,
      uncached32kTtftP99Ms: 2500,
      prefillShareBps: 7500,
      activeGpuReplicas: 10,
      crossReplicaMissBps: 2500
    })
    expect(gates.mask).toBe(
      TCO_GATE_BIT_GPU_TP_EP + TCO_GATE_BIT_XPYD_DISAGG + TCO_GATE_BIT_G4_NETWORK_KV
    )
  })

  it.effect(
    "verifies 75% -> 85% -> 50% Schmitt-trigger wakeup hysteresis, signed kind: 31991 beacons, and Standby Pylon absorption before Flex-Start",
    () =>
      Effect.gen(function*() {
        const keypair = generateNostrKeypair()
        const publishedBeacons: Array<SignedNostrEvent> = []
        const flexStartCalls: Array<FlexStartBurstRequest> = []

        const controller = yield* makeFleetTcoWakeupController({
          modelMerkleRoot: MODEL_MERKLE_ROOT,
          minAtLevel: 2,
          offeredUsdMicrosPer1M: 1_400_000,
          ttlSec: 300,
          queueHighWatermark: 8,
          beaconPrivateKeyHex: keypair.privateKeyHex,
          publishBeacon: (ev) =>
            Effect.sync(() => {
              publishedBeacons.push(ev)
            }),
          triggerFlexStart: (req) =>
            Effect.sync(() => {
              flexStartCalls.push(req)
            })
        })

        // Step 0: Calm baseline (50% util) -> disarmed, 0 beacons, 0 Flex-Start
        const t0 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes(),
          weeklyCreditsBilledMicros: 4_800_000_000,
          verifiedWarmPylons: 3,
          overrideCloudUtilBps: 5000,
          overrideCloudQueueDepth: 1
        })
        expect(t0.wakeup.action).toBe("disarmed")
        expect(t0.wakeup.armed).toBe(false)
        expect(t0.wakeup.beaconEmitted).toBe(false)
        expect(t0.burstCapacity.decision).toBe("none")
        expect(t0.report.totals.unattributedSpendMicros).toBe(0)
        expect(publishedBeacons).toHaveLength(0)
        expect(flexStartCalls).toHaveLength(0)
        // Swarm ($1.20/1M) < Cloud -> overflow threshold lowers 80 -> 75%
        expect(t0.overflowControl.recommendedTpuOverflowPct).toBe(75)
        assertStrictUsdOnly(t0)

        // Step 1: Surge crosses 75% -> arms & emits signed kind: 31991 wakeup beacon FIRST (0 Flex-Start!)
        yield* TestClock.adjust("30 seconds")
        const t1 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes(),
          weeklyCreditsBilledMicros: 4_800_000_000,
          verifiedWarmPylons: 0,
          overrideCloudUtilBps: 7500,
          overrideCloudQueueDepth: 2
        })
        expect(t1.wakeup.action).toBe("armed_emit")
        expect(t1.wakeup.armed).toBe(true)
        expect(t1.wakeup.beaconEmitted).toBe(true)
        expect(t1.wakeup.beaconEmitCount).toBe(1)
        expect(t1.burstCapacity.decision).toBe("wake_pylons_first")
        expect(t1.burstCapacity.flexStartTriggered).toBe(false)
        expect(publishedBeacons).toHaveLength(1)
        expect(flexStartCalls).toHaveLength(0)
        // Zero warm pylons -> SLA guardrail restores overflow threshold 75 -> 80%
        expect(t1.overflowControl.recommendedTpuOverflowPct).toBe(80)
        expect(t1.overflowControl.slaGuardrailActive).toBe(true)

        const beacon = publishedBeacons[0]!
        expect(beacon.kind).toBe(NOSTR_PYLON_WAKEUP_BEACON_KIND)
        const verified = verifyWakeupBeaconEvent(beacon)
        expect(verified.ok).toBe(true)
        if (verified.ok) {
          expect(verified.payload.schema).toBe(TCO_WAKEUP_BEACON_SCHEMA)
          expect(verified.payload.model_merkle_root).toBe(MODEL_MERKLE_ROOT)
          expect(verified.payload.min_at_level).toBe(2)
          expect(verified.payload.ttl_sec).toBe(300)
          expect(verified.payload.cloud_util_bps).toBe(7500)
        }
        assertStrictUsdOnly(t1)

        // Step 2: Brief dip to 50% at +60s (< 180s min_hold_sec) -> MUST hold armed (0 flapping!)
        yield* TestClock.adjust("60 seconds")
        const t2 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes(),
          weeklyCreditsBilledMicros: 4_800_000_000,
          verifiedWarmPylons: 4,
          overrideCloudUtilBps: 5000,
          overrideCloudQueueDepth: 0
        })
        expect(t2.wakeup.action).toBe("armed_hold")
        expect(t2.wakeup.armed).toBe(true)
        expect(t2.wakeup.beaconEmitted).toBe(false)
        expect(t2.wakeup.elapsedSinceArmedSec).toBe(60)
        expect(publishedBeacons).toHaveLength(1)
        expect(flexStartCalls).toHaveLength(0)

        // Step 3: Sustained 85% load at +180s total, WITH 4 Standby Pylons now warm & SLA passing
        // -> refreshes wakeup beacon, Standby Pylons absorb surge, STILL 0 paid Flex-Start calls!
        yield* TestClock.adjust("120 seconds")
        const t3 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes(),
          weeklyCreditsBilledMicros: 4_800_000_000,
          verifiedWarmPylons: 4,
          overrideCloudUtilBps: 8500,
          overrideCloudQueueDepth: 4
        })
        expect(t3.wakeup.action).toBe("armed_emit")
        expect(t3.wakeup.armed).toBe(true)
        expect(t3.wakeup.beaconEmitted).toBe(true)
        expect(t3.wakeup.beaconEmitCount).toBe(2)
        expect(t3.burstCapacity.decision).toBe("wake_pylons_first")
        expect(t3.burstCapacity.flexStartTriggered).toBe(false)
        expect(flexStartCalls).toHaveLength(0)

        // Step 4: Cooldown into deadband (60%) at +210s -> stays armed_hold (no flap!)
        yield* TestClock.adjust("30 seconds")
        const t4 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes(),
          weeklyCreditsBilledMicros: 4_800_000_000,
          verifiedWarmPylons: 4,
          overrideCloudUtilBps: 6000,
          overrideCloudQueueDepth: 1
        })
        expect(t4.wakeup.action).toBe("armed_hold")
        expect(t4.wakeup.armed).toBe(true)

        // Step 5: Cooldown to 50% (<= 55%) past hold window -> disarms cleanly!
        yield* TestClock.adjust("30 seconds")
        const t5 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes(),
          weeklyCreditsBilledMicros: 4_800_000_000,
          verifiedWarmPylons: 4,
          overrideCloudUtilBps: 5000,
          overrideCloudQueueDepth: 0
        })
        expect(t5.wakeup.action).toBe("disarmed")
        expect(t5.wakeup.armed).toBe(false)
        expect(t5.burstCapacity.decision).toBe("none")
        expect(flexStartCalls).toHaveLength(0)

        const webStatus = yield* controller.getWebStatusSnapshot()
        expect(webStatus.currency).toBe("USD")
        expect(webStatus.schema).toBe(TCO_WEEKLY_REPORT_SCHEMA)
        assertStrictUsdOnly(webStatus)
      }).pipe(Effect.provide(TestClock.layer()))
  )

  it.effect(
    "triggers paid Flex-Start ONLY after Standby Pylon wakeup hold window expires with zero warm pylons or SLA breach",
    () =>
      Effect.gen(function*() {
        const flexStartCalls: Array<FlexStartBurstRequest> = []
        const controller = yield* makeFleetTcoWakeupController({
          modelMerkleRoot: MODEL_MERKLE_ROOT,
          triggerFlexStart: (req) =>
            Effect.sync(() => {
              flexStartCalls.push(req)
            })
        })

        // Initial surge at t=0 -> wakes Standby Pylons first (no Flex-Start)
        const r0 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes({ p99TtftMs: 3600 }),
          verifiedWarmPylons: 0,
          overrideCloudUtilBps: 8800,
          overrideCloudQueueDepth: 12
        })
        expect(r0.wakeup.action).toBe("armed_emit")
        expect(r0.burstCapacity.decision).toBe("wake_pylons_first")
        expect(flexStartCalls).toHaveLength(0)

        // Past 180s hold window with persistent saturation & SLA breach -> Flex-Start permitted
        yield* TestClock.adjust("185 seconds")
        const r1 = yield* controller.evaluateCycle({
          nodes: makeBaselineNodes({ p99TtftMs: 3600 }),
          verifiedWarmPylons: 0,
          overrideCloudUtilBps: 9000,
          overrideCloudQueueDepth: 14
        })
        expect(r1.burstCapacity.decision).toBe("provision_flex_start")
        expect(r1.burstCapacity.flexStartTriggered).toBe(true)
        expect(flexStartCalls).toHaveLength(1)
        expect(flexStartCalls[0]?.elapsedSinceWakeupSec).toBeGreaterThanOrEqual(180)
      }).pipe(Effect.provide(TestClock.layer()))
  )

  it.effect(
    "scrapes live loopback 4-plane Prometheus /metrics (ports 19641-19644) and live CreditLedgerService swarm turns",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
          const nowMs = yield* Clock.currentTimeMillis
          const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
          const settler = yield* makeSwarmDualLedgerSettler(ledger)

          // Seed buyer & settle a real USD-only swarm turn via Dual-Ledger settler (OO-17)
          yield* ledger.grantCredits!({
            accountId: "acct_tco_buyer",
            grantId: "seed_tco_buyer",
            amountMicros: 50_000_000,
            expiresAtMs: nowMs + 86_400_000 * 30,
            reason: "tco_test_seed",
            nowMs
          })
          yield* settler.settleTurn({
            receiptId: "rcpt_tco_live_001",
            buyerAccountId: "acct_tco_buyer",
            model: "psionic-qwen4",
            stages: [
              {
                stageIdx: 0,
                operatorAccountId: "acct_pylon_op_0",
                pylonId: "pylon-0",
                weightBytes: 500,
                kvBytes: 100
              }
            ],
            validatorAccountId: "acct_pylon_val_0",
            validatorBps: 500,
            loraAuthorAccountId: "acct_lora_0",
            loraRoyaltyBps: 1000,
            platformFeeBps: 1000,
            promptTokens: 1_000_000,
            cachedTokens: 750_000,
            completionTokens: 125_000,
            totalBuyerDebitMicros: 2_000_000,
            verdict: "pass"
          })

          const ledgerSnap = yield* aggregateSwarmLedgerSnapshot(ledger, [
            "acct_tco_buyer",
            "acct_pylon_op_0",
            "acct_pylon_val_0",
            "acct_lora_0"
          ])
          expect(ledgerSnap.weeklyCreditsBilledMicros).toBe(2_000_000)
          expect(ledgerSnap.swarmPayoutMicros).toBe(1_800_000)

          // Spin up 4 loopback Prometheus /metrics endpoints strictly on ports 19641-19644
          const p0Ref = {
            text: makeSampleMetricsText({
              activeSlots: 1,
              maxSlots: 8,
              queueDepth: 0,
              inputTokens: 5_000_000,
              g1CachedTokens: 15_000_000,
              g2CachedTokens: 2_000_000,
              outputTokens: 3_000_000
            })
          }
          const p1Ref = {
            text: makeSampleMetricsText({
              activeSlots: 26,
              maxSlots: 32,
              queueDepth: 4,
              inputTokens: 40_000_000,
              g1CachedTokens: 120_000_000,
              g2CachedTokens: 30_000_000,
              outputTokens: 25_000_000,
              ttftP99BucketMs: 1100,
              itlP99BucketMs: 26
            })
          }
          const p2Ref = {
            text: makeSampleMetricsText({
              activeSlots: 102,
              maxSlots: 128,
              queueDepth: 5,
              inputTokens: 140_000_000,
              g1CachedTokens: 600_000_000,
              g2CachedTokens: 200_000_000,
              outputTokens: 110_000_000,
              ttftP99BucketMs: 650,
              itlP99BucketMs: 22,
              tpuTrainSteps: 100
            })
          }
          const p3Ref = {
            text: makeSampleMetricsText({
              activeSlots: 6,
              maxSlots: 32,
              queueDepth: 0,
              inputTokens: 20_000_000,
              g1CachedTokens: 40_000_000,
              g2CachedTokens: 10_000_000,
              outputTokens: 35_000_000,
              ttftP99BucketMs: 520,
              itlP99BucketMs: 24
            })
          }

          yield* withLoopbackMetricsServer(19641, p0Ref)
          yield* withLoopbackMetricsServer(19642, p1Ref)
          yield* withLoopbackMetricsServer(19643, p2Ref)
          yield* withLoopbackMetricsServer(19644, p3Ref)

          const controller = yield* makeFleetTcoWakeupController({
            modelMerkleRoot: MODEL_MERKLE_ROOT,
            creditLedger: ledger,
            swarmLedgerAccountIds: [
              "acct_tco_buyer",
              "acct_pylon_op_0",
              "acct_pylon_val_0",
              "acct_lora_0"
            ],
            prometheusEndpoints: [
              {
                nodeId: "owner-local-1",
                plane: "PLANE_0_OWNED",
                metricsUrl: "http://127.0.0.1:19641/metrics",
                hardwareSku: "owned-local",
                activeHours: 168
              },
              {
                nodeId: "oa-conf-h100-us-1",
                plane: "PLANE_1_CLOUD_TEE",
                metricsUrl: "http://127.0.0.1:19642/metrics",
                hardwareSku: "h100-sxm-80gb-cc",
                activeHours: 168
              },
              {
                nodeId: "oa-serve-asia",
                plane: "PLANE_2_CLOUD_TPU",
                metricsUrl: "http://127.0.0.1:19643/metrics",
                hardwareSku: "tpu-v6e-8",
                activeHours: 168,
                v2TrainingOffsetMicrosPerStep: 10_000_000 // 100 steps * $10 = $1,000 offset
              },
              {
                nodeId: "pylon-swarm-node-1",
                plane: "PLANE_3_PYLON_SWARM",
                metricsUrl: "http://127.0.0.1:19644/metrics",
                hardwareSku: "pylon-swarm-node",
                activeHours: 168
              }
            ]
          })

          const evalRes = yield* controller.evaluateCycle({
            verifiedWarmPylons: 2
          })

          // Cloud util = (26 + 102) / (32 + 128) = 128 / 160 = 8000 bps (>= 7500 -> arms & emits beacon!)
          expect(evalRes.report.totals.cloudUtilizationBps).toBe(8000)
          expect(evalRes.report.totals.cloudQueueDepth).toBe(9)
          expect(evalRes.report.totals.unattributedSpendMicros).toBe(0)
          expect(evalRes.report.totals.v2TrainingOffsetAppliedMicros).toBe(1_000_000_000)
          expect(evalRes.wakeup.action).toBe("armed_emit")
          expect(evalRes.wakeup.beaconEmitted).toBe(true)

          const plane0 = evalRes.report.planes.find((p) => p.plane === "PLANE_0_OWNED")
          const plane2 = evalRes.report.planes.find((p) => p.plane === "PLANE_2_CLOUD_TPU")
          expect(plane0?.netSpendMicros).toBe(0)
          expect(plane2?.v2TrainingOffsetAppliedMicros).toBe(1_000_000_000)
          expect(plane2?.inputCachedG1Tokens).toBe(600_000_000)
          expect(plane2?.inputCachedG2Tokens).toBe(200_000_000)

          const markdown = formatWeeklyTcoMarkdown(evalRes.report, evalRes)
          expect(markdown).toContain("PLANE_0_OWNED")
          expect(markdown).toContain("PLANE_1_CLOUD_TEE")
          expect(markdown).toContain("PLANE_2_CLOUD_TPU")
          expect(markdown).toContain("PLANE_3_PYLON_SWARM")
          assertStrictUsdOnly(evalRes)
          assertStrictUsdOnly(markdown)
        })
      )
  )

  it.effect("fails closed when any forbidden non-USD currency term leaks into a v1 web payload", () =>
    Effect.gen(function*() {
      const ok = yield* assertUsdOnlyWebPayload({ currency: "USD", amount: "$12.50" })
      expect(ok.currency).toBe("USD")

      const badExit = yield* Effect.exit(
        assertUsdOnlyWebPayload({ currency: "USD", note: "1200 sats bonus" })
      )
      expect(Exit.isFailure(badExit)).toBe(true)

      const samples = parsePrometheusMetricsText(
        '# comment\npsionic_active_slots{backend="us"} 12\npsionic_queue_depth 3\n'
      )
      expect(samples).toHaveLength(2)
      expect(samples[0]?.labels["backend"]).toBe("us")
      expect(samples[1]?.value).toBe(3)

      const report = buildWeeklyTcoReport({
        generatedAtMs: 1_765_000_000_000,
        nodes: makeBaselineNodes(),
        weeklyCreditsBilledMicros: 5_000_000_000
      })
      expect(report.totals.unattributedSpendMicros).toBe(0)
      assertStrictUsdOnly(report)
    })
  )
})
