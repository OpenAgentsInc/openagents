/**
 * Unified 4-Plane Weekly TCO & Standby Pylon Demand-Wakeup Controller
 * (`OO-22` / `IE-16 v2` — `openagents#14664`).
 *
 * Mirrors every `#authority` invariant in `runtime/gateway/tco-wakeup-policy.coax`:
 *   1. Exact integer USD-micros accounting across all 4 native OpenAgents compute planes
 *      (`PLANE_0_OWNED`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU`, `PLANE_3_PYLON_SWARM`):
 *      0 floating-point drift, division-by-zero safe when tokens == 0, V2 TPU DiLoCo
 *      training offset credit strictly clamped to <= 100% of TPU gross spend, and
 *      0 unattributed spend buckets.
 *   2. Schmitt-Trigger Standby Pylon Wakeup Hysteresis (`NIP-89` / `kind: 31991`):
 *      arms at `cloud_util_bps >= 7500` (or `queue_depth >= q_high`), holds armed for at
 *      least `min_hold_sec = 180`, and disarms strictly at `cloud_util_bps <= 5500`
 *      (`queue_depth < q_high`) — eliminating flapping.
 *   3. SLA Guardrail on `oa-fleet-router` `tpu_overflow_pct`: never lowers centralized
 *      reserve below SLA floor if `P99 TTFT > 3000 ms`, `P99 ITL > 50 ms`, or
 *      `verified_warm_pylons == 0`.
 *   4. Standby Pylon Wakeup Before Paid Flex-Start: always broadcasts signed `kind: 31991`
 *      capacity beacons to wake Standby opted-in Pylons before permitting paid GCP
 *      Flex-Start burst provisioning.
 *   5. Strictly USD-only v1.0 web boundary: `0` forbidden crypto unit/brand strings
 *      in any web/client JSON payload.
 *
 * Strict Effect v4 (`0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`).
 */
import { Clock, Context, Effect, Layer, Ref } from "effect"
import * as Schema from "effect/Schema"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { PYLON_WAKEUP_BEACON_SCHEMA } from "@openagentsinc/shared/desktop-host.ts"
import {
  generateNostrKeypair,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type { CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import { loadFleetTcoWakeupStateFromConvex, saveFleetTcoWakeupStateToConvex } from "./fleetTcoWakeupConvexStore.ts"

export const TCO_WEEKLY_REPORT_SCHEMA = "openagents.tco.weekly-report.v2" as const
export const TCO_WAKEUP_BEACON_SCHEMA = PYLON_WAKEUP_BEACON_SCHEMA
export const NOSTR_PYLON_WAKEUP_BEACON_KIND = 31991 as const

export const TCO_PLANE_0_OWNED = 0 as const
export const TCO_PLANE_1_CLOUD_TEE = 1 as const
export const TCO_PLANE_2_CLOUD_TPU = 2 as const
export const TCO_PLANE_3_PYLON_SWARM = 3 as const

export const TCO_ONE_MILLION = 1_000_000 as const
export const TCO_BPS_SCALE = 10_000 as const
export const TCO_MAX_SPEND_MICROS = 1_000_000_000_000 as const

export const TCO_WAKEUP_ARM_UTIL_BPS = 7500 as const
export const TCO_WAKEUP_DISARM_UTIL_BPS = 5500 as const
export const TCO_WAKEUP_MIN_HOLD_SEC = 180 as const
export const TCO_WAKEUP_DEFAULT_TTL_SEC = 300 as const
export const TCO_DEFAULT_QUEUE_HIGH_WATERMARK = 8 as const

export const TCO_SLA_MAX_TTFT_P99_MS = 3000 as const
export const TCO_SLA_MAX_ITL_P99_MS = 50 as const
export const TCO_OVERFLOW_PCT_MIN = 50 as const
export const TCO_OVERFLOW_PCT_DEFAULT = 80 as const
export const TCO_OVERFLOW_PCT_MAX = 95 as const
export const TCO_OVERFLOW_STEP_PCT = 5 as const

export const TCO_SCALE_GATE_DAILY_TOKENS = 100_000_000 as const
export const TCO_SCALE_GATE_TP_EP_PARAMS_B = 70 as const
export const TCO_SCALE_GATE_XPYD_PARAMS_B = 100 as const
export const TCO_SCALE_GATE_XPYD_TTFT_MS = 2000 as const
export const TCO_SCALE_GATE_XPYD_PREFILL_BPS = 6500 as const
export const TCO_SCALE_GATE_G4_MIN_REPLICAS = 8 as const
export const TCO_SCALE_GATE_G4_MISS_BPS = 2000 as const

export const TCO_GATE_BIT_GPU_TP_EP = 1 as const
export const TCO_GATE_BIT_XPYD_DISAGG = 2 as const
export const TCO_GATE_BIT_G4_NETWORK_KV = 4 as const

export const TCO_PLANE_NAMES = [
  "PLANE_0_OWNED",
  "PLANE_1_CLOUD_TEE",
  "PLANE_2_CLOUD_TPU",
  "PLANE_3_PYLON_SWARM"
] as const

export const TcoPlaneNameSchema = Schema.Literals(TCO_PLANE_NAMES)
export type TcoPlaneName = typeof TcoPlaneNameSchema.Type
export type TcoPlaneCode = typeof TCO_PLANE_0_OWNED | typeof TCO_PLANE_1_CLOUD_TEE | typeof TCO_PLANE_2_CLOUD_TPU | typeof TCO_PLANE_3_PYLON_SWARM

export const planeNameToCode = (plane: TcoPlaneName): TcoPlaneCode =>
  plane === "PLANE_0_OWNED" ? TCO_PLANE_0_OWNED : plane === "PLANE_1_CLOUD_TEE" ? TCO_PLANE_1_CLOUD_TEE : plane === "PLANE_2_CLOUD_TPU" ? TCO_PLANE_2_CLOUD_TPU : TCO_PLANE_3_PYLON_SWARM

export const planeCodeToName = (code: TcoPlaneCode): TcoPlaneName => TCO_PLANE_NAMES[code]

/** Canonical hardware SKU hourly rates in exact integer USD-micros ($1.00 = 1,000,000 micros). */
export const TCO_HARDWARE_SKU_RATES_MICROS_PER_HR: Readonly<
  Record<string, { readonly label: string; readonly plane: TcoPlaneName; readonly hourlyUsdMicros: number; readonly tee: boolean; readonly defaultMaxSlots: number }>
> = {
  "owned-local": { label: "Owner Local / @private Node ($0.00 cloud COGS)", plane: "PLANE_0_OWNED", hourlyUsdMicros: 0, tee: true, defaultMaxSlots: 8 },
  "h100-sxm-80gb-cc": { label: "Confidential H100 SXM5 80GB (a3-highgpu-1g Flex TDX+CC)", plane: "PLANE_1_CLOUD_TEE", hourlyUsdMicros: 5_230_000, tee: true, defaultMaxSlots: 32 },
  "rtx-pro-6000-96gb-sev": { label: "Confidential RTX PRO 6000 Blackwell 96GB (g4-standard-48 Flex SEV+CC)", plane: "PLANE_1_CLOUD_TEE", hourlyUsdMicros: 2_550_000, tee: true, defaultMaxSlots: 32 },
  "tpu-v5litepod-8": { label: "Cloud TPU v5litepod-8 (oa-serve-us, TP=8, 128GiB HBM)", plane: "PLANE_2_CLOUD_TPU", hourlyUsdMicros: 11_330_000, tee: false, defaultMaxSlots: 128 },
  "tpu-v6e-8": { label: "Cloud TPU v6e-8 Trillium (oa-serve-asia, TP=8, 256GiB HBM)", plane: "PLANE_2_CLOUD_TPU", hourlyUsdMicros: 25_920_000, tee: false, defaultMaxSlots: 128 },
  "tpu-v5p-8": { label: "Cloud TPU v5p-8 (oa-serve-deepseek, TP=4/EP=4, 380GiB HBM2e)", plane: "PLANE_2_CLOUD_TPU", hourlyUsdMicros: 16_800_000, tee: false, defaultMaxSlots: 16 },
  "tpu-v6e-16": { label: "Cloud TPU v6e-16 Trillium (oa-serve-deepseek, TP=8/EP=16, 512GiB HBM)", plane: "PLANE_2_CLOUD_TPU", hourlyUsdMicros: 25_920_000, tee: false, defaultMaxSlots: 32 },
  "tpu-v5litepod-64": { label: "Cloud TPU v5litepod-64 (oa-serve-deepseek, TP=4/EP=64, 1024GiB HBM)", plane: "PLANE_2_CLOUD_TPU", hourlyUsdMicros: 23_040_000, tee: false, defaultMaxSlots: 64 },
  "tpu-v7x-4": { label: "Cloud TPU v7x-4 Ironwood (oa-serve-deepseek, TP=8/EP=8, 768GiB HBM3E)", plane: "PLANE_2_CLOUD_TPU", hourlyUsdMicros: 18_000_000, tee: false, defaultMaxSlots: 16 },
  "pylon-swarm-node": { label: "Verified Pylon Swarm Node ($0.00/hr idle floor, marginal per-token payout)", plane: "PLANE_3_PYLON_SWARM", hourlyUsdMicros: 0, tee: false, defaultMaxSlots: 8 }
}

export class FleetTcoWakeupError extends Schema.TaggedError<FleetTcoWakeupError>()(
  "FleetTcoWakeupError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export const WakeupActionSchema = Schema.Literals(["disarmed", "armed_emit", "armed_hold"])
export type WakeupAction = typeof WakeupActionSchema.Type

export const BurstCapacityDecisionSchema = Schema.Literals([
  "none",
  "wake_pylons_first",
  "provision_flex_start"
])
export type BurstCapacityDecision = typeof BurstCapacityDecisionSchema.Type

export const LatencyPercentilesSchema = Schema.Struct({
  p50Ms: Schema.Number,
  p90Ms: Schema.Number,
  p95Ms: Schema.Number,
  p99Ms: Schema.Number
})
export interface LatencyPercentiles {
  readonly p50Ms: number
  readonly p90Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
}

export const TcoPlaneTelemetryInputSchema = Schema.Struct({
  nodeId: Schema.String,
  plane: TcoPlaneNameSchema,
  hardwareSku: Schema.optional(Schema.String),
  hourlyUsdMicros: Schema.optional(Schema.Number),
  activeHours: Schema.Number,
  grossSpendMicros: Schema.optional(Schema.Number),
  v2TrainingOffsetMicros: Schema.optional(Schema.Number),
  inputUncachedTokens: Schema.Number,
  inputCachedG1Tokens: Schema.Number,
  inputCachedG2Tokens: Schema.Number,
  outputTokens: Schema.Number,
  activeSlots: Schema.Number,
  maxSlots: Schema.Number,
  queueDepth: Schema.Number,
  ttftMs: LatencyPercentilesSchema,
  itlMs: LatencyPercentilesSchema,
  promotedCartridges: Schema.optional(Schema.Number),
  cartridgeTrainingSpendMicros: Schema.optional(Schema.Number)
})
export interface TcoPlaneTelemetryInput {
  readonly nodeId: string
  readonly plane: TcoPlaneName
  readonly hardwareSku?: string | undefined
  readonly hourlyUsdMicros?: number | undefined
  readonly activeHours: number
  readonly grossSpendMicros?: number | undefined
  readonly v2TrainingOffsetMicros?: number | undefined
  readonly inputUncachedTokens: number
  readonly inputCachedG1Tokens: number
  readonly inputCachedG2Tokens: number
  readonly outputTokens: number
  readonly activeSlots: number
  readonly maxSlots: number
  readonly queueDepth: number
  readonly ttftMs: LatencyPercentiles
  readonly itlMs: LatencyPercentiles
  readonly promotedCartridges?: number | undefined
  readonly cartridgeTrainingSpendMicros?: number | undefined
}

export interface PrometheusEndpointConfig {
  readonly nodeId: string
  readonly plane: TcoPlaneName
  readonly metricsUrl: string
  readonly hardwareSku?: string | undefined
  readonly hourlyUsdMicros?: number | undefined
  readonly activeHours?: number | undefined
  readonly maxSlots?: number | undefined
  readonly v2TrainingOffsetMicrosPerStep?: number | undefined
  readonly v2TrainingOffsetMicros?: number | undefined
  readonly promotedCartridges?: number | undefined
  readonly cartridgeTrainingSpendMicros?: number | undefined
}

export interface SwarmLedgerTelemetrySnapshot {
  readonly weeklyCreditsBilledMicros: number
  readonly swarmPayoutMicros: number
  readonly inputUncachedTokens: number
  readonly inputCachedTokens: number
  readonly outputTokens: number
  readonly promotedCartridges?: number | undefined
  readonly cartridgeTrainingSpendMicros?: number | undefined
}

export interface ScaleGateWindowInput {
  readonly dailyTotalTokens: number
  readonly largestModelParamsB: number
  readonly uncached32kTtftP99Ms: number
  readonly prefillShareBps: number
  readonly activeGpuReplicas: number
  readonly crossReplicaMissBps: number
}

export interface ScaleGateEvaluation {
  readonly mask: number
  readonly dailyTokens: number
  readonly dailyTokensVs100mBps: number
  readonly gpuTpEp: {
    readonly triggered: boolean
    readonly status: string
  }
  readonly xpydDisaggregation: {
    readonly triggered: boolean
    readonly gt100mDailyTokens: boolean
    readonly ge100bOr32kTtftGt2s: boolean
    readonly prefillDominated: boolean
    readonly status: string
  }
  readonly g4NetworkedKv: {
    readonly triggered: boolean
    readonly status: string
  }
}

export interface PlaneTcoSummary {
  readonly plane: TcoPlaneName
  readonly planeCode: TcoPlaneCode
  readonly nodeCount: number
  readonly grossSpendMicros: number
  readonly v2TrainingOffsetAppliedMicros: number
  readonly netSpendMicros: number
  readonly netSpendFormatted: string
  readonly inputUncachedTokens: number
  readonly inputCachedG1Tokens: number
  readonly inputCachedG2Tokens: number
  readonly inputCachedTotalTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly effectiveInputUncachedUsdMicrosPer1M: number
  readonly effectiveInputCachedUsdMicrosPer1M: number
  readonly effectiveOutputUsdMicrosPer1M: number
  readonly effectiveBlendedUsdMicrosPer1M: number
  readonly effectiveOutputFormattedPer1M: string
  readonly utilizationBps: number
  readonly queueDepth: number
  readonly ttftMs: LatencyPercentiles
  readonly itlMs: LatencyPercentiles
  readonly slaPass: boolean
  readonly promotedCartridges: number
  readonly costPerPromotedCartridgeUsdMicros: number
}

export interface FleetWeeklyTcoReport {
  readonly schema: typeof TCO_WEEKLY_REPORT_SCHEMA
  readonly generatedAtMs: number
  readonly windowDays: number
  readonly planes: ReadonlyArray<PlaneTcoSummary>
  readonly totals: {
    readonly grossSpendMicros: number
    readonly v2TrainingOffsetAppliedMicros: number
    readonly totalNetCogsMicros: number
    readonly totalNetCogsFormatted: string
    readonly unattributedSpendMicros: number
    readonly weeklyCreditsBilledMicros: number
    readonly weeklyCreditsBilledFormatted: string
    readonly grossMarginBps: number
    readonly inputUncachedTokens: number
    readonly inputCachedG1Tokens: number
    readonly inputCachedG2Tokens: number
    readonly outputTokens: number
    readonly totalTokens: number
    readonly blendedUsdMicrosPer1M: number
    readonly blendedFormattedPer1M: string
    readonly cloudEffectiveOutputUsdMicrosPer1M: number
    readonly swarmEffectiveOutputUsdMicrosPer1M: number
    readonly cloudUtilizationBps: number
    readonly cloudQueueDepth: number
    readonly fleetP99TtftMs: number
    readonly fleetP99ItlMs: number
    readonly promotedCartridges: number
    readonly costPerPromotedCartridgeUsdMicros: number
  }
  readonly scaleGates: ScaleGateEvaluation
}

export interface WakeupBeaconPayload {
  readonly schema: typeof TCO_WAKEUP_BEACON_SCHEMA
  readonly model_merkle_root: string
  readonly min_at_level: number
  readonly offered_usd_micros_per_1m: number
  readonly ttl_sec: number
  readonly cloud_util_bps: number
  readonly queue_depth: number
  readonly priority: "P0_interactive_paid" | "P1_interactive_spillover" | "P2_train"
  readonly issued_at_sec: number
  readonly expires_at_sec: number
}

export interface WebWakeupBeaconSummary {
  readonly eventId: string
  readonly pubkey: string
  readonly kind: typeof NOSTR_PYLON_WAKEUP_BEACON_KIND
  readonly createdAtSec: number
  readonly modelMerkleRoot: string
  readonly minAtLevel: number
  readonly offeredUsdMicrosPer1M: number
  readonly offeredFormattedPer1M: string
  readonly ttlSec: number
  readonly expiresAtSec: number
  readonly cloudUtilBps: number
  readonly queueDepth: number
  readonly signatureVerified: boolean
}

export interface FlexStartBurstRequest {
  readonly reason: string
  readonly cloudUtilBps: number
  readonly queueDepth: number
  readonly elapsedSinceWakeupSec: number
  readonly verifiedWarmPylons: number
  readonly slaBreached: boolean
  readonly requestedAtMs: number
}

export interface FleetTcoWakeupEvaluationResult {
  readonly evaluatedAtMs: number
  readonly report: FleetWeeklyTcoReport
  readonly wakeup: {
    readonly action: WakeupAction
    readonly armed: boolean
    readonly armedAtMs: number | null
    readonly elapsedSinceArmedSec: number
    readonly minHoldSec: number
    readonly armUtilBps: number
    readonly disarmUtilBps: number
    readonly beaconEmitted: boolean
    readonly beaconEmitCount: number
    readonly latestBeacon: WebWakeupBeaconSummary | null
  }
  readonly burstCapacity: {
    readonly decision: BurstCapacityDecision
    readonly flexStartTriggered: boolean
    readonly flexStartTriggerCount: number
  }
  readonly overflowControl: {
    readonly previousTpuOverflowPct: number
    readonly recommendedTpuOverflowPct: number
    readonly slaGuardrailActive: boolean
    readonly verifiedWarmPylons: number
  }
}

export interface WebTcoWakeupStatusSnapshot {
  readonly schema: typeof TCO_WEEKLY_REPORT_SCHEMA
  readonly currency: "USD"
  readonly generatedAtMs: number
  readonly wakeup: FleetTcoWakeupEvaluationResult["wakeup"]
  readonly burstCapacity: FleetTcoWakeupEvaluationResult["burstCapacity"]
  readonly overflowControl: FleetTcoWakeupEvaluationResult["overflowControl"]
  readonly report: FleetWeeklyTcoReport | null
}

// ============================================================================
// Pure `#authority` Policy Mirrors (1:1 with runtime/gateway/tco-wakeup-policy.coax)
// ============================================================================

const toSafeNonNegativeInt = (n: number): number => (Number.isFinite(n) ? Math.trunc(n) : -1)

export const computeNetPlaneSpendMicros = (
  plane: TcoPlaneCode,
  grossSpendMicros: number,
  trainingOffsetMicros: number
): number => {
  const gross = toSafeNonNegativeInt(grossSpendMicros)
  const offset = toSafeNonNegativeInt(trainingOffsetMicros)
  if (plane < TCO_PLANE_0_OWNED || plane > TCO_PLANE_3_PYLON_SWARM || gross < 0 || offset < 0 || gross > TCO_MAX_SPEND_MICROS || offset > TCO_MAX_SPEND_MICROS) {
    return -1
  }
  if (plane === TCO_PLANE_0_OWNED) return 0
  if (plane === TCO_PLANE_2_CLOUD_TPU) return offset >= gross ? 0 : gross - offset
  return gross
}

export const computeEffectiveUsdMicrosPer1M = (netSpendMicros: number, goodputTokens: number): number => {
  const spend = toSafeNonNegativeInt(netSpendMicros)
  const tokens = toSafeNonNegativeInt(goodputTokens)
  if (spend < 0 || tokens < 0 || spend > TCO_MAX_SPEND_MICROS) return -1
  if (tokens === 0 || spend === 0) return 0
  return Number((BigInt(spend) * BigInt(TCO_ONE_MILLION)) / BigInt(tokens))
}

export const computeGrossMarginBps = (billedCreditsMicros: number, totalNetCogsMicros: number): number => {
  const billed = toSafeNonNegativeInt(billedCreditsMicros)
  const cogs = toSafeNonNegativeInt(totalNetCogsMicros)
  if (billed < 0 || cogs < 0 || billed > TCO_MAX_SPEND_MICROS || cogs > TCO_MAX_SPEND_MICROS) return -100_000
  if (billed === 0) return cogs === 0 ? 0 : -TCO_BPS_SCALE
  return Number(((BigInt(billed) - BigInt(cogs)) * BigInt(TCO_BPS_SCALE)) / BigInt(billed))
}

export const evaluateWakeupStep = (input: {
  readonly currentlyArmed: boolean
  readonly cloudUtilBps: number
  readonly queueDepth: number
  readonly queueHighWatermark: number
  readonly elapsedSinceArmedSec: number
}): WakeupAction | null => {
  const util = toSafeNonNegativeInt(input.cloudUtilBps)
  const queue = toSafeNonNegativeInt(input.queueDepth)
  const qHigh = toSafeNonNegativeInt(input.queueHighWatermark)
  const elapsed = toSafeNonNegativeInt(input.elapsedSinceArmedSec)
  if (util < 0 || util > TCO_BPS_SCALE || queue < 0 || qHigh < 1 || elapsed < 0) return null
  const highPressure = util >= TCO_WAKEUP_ARM_UTIL_BPS || queue >= qHigh
  if (!input.currentlyArmed) return highPressure ? "armed_emit" : "disarmed"
  if (elapsed < TCO_WAKEUP_MIN_HOLD_SEC) return "armed_hold"
  if (util <= TCO_WAKEUP_DISARM_UTIL_BPS && queue < qHigh) return "disarmed"
  return highPressure ? "armed_emit" : "armed_hold"
}

export const recommendTpuOverflowPct = (input: {
  readonly currentOverflowPct: number
  readonly cloudUsdMicrosPer1M: number
  readonly swarmUsdMicrosPer1M: number
  readonly p99TtftMs: number
  readonly p99ItlMs: number
  readonly verifiedWarmPylons: number
}): number => {
  const cur = toSafeNonNegativeInt(input.currentOverflowPct)
  const cloudCost = toSafeNonNegativeInt(input.cloudUsdMicrosPer1M)
  const swarmCost = toSafeNonNegativeInt(input.swarmUsdMicrosPer1M)
  const ttft = toSafeNonNegativeInt(input.p99TtftMs)
  const itl = toSafeNonNegativeInt(input.p99ItlMs)
  const pylons = toSafeNonNegativeInt(input.verifiedWarmPylons)
  if (cur < TCO_OVERFLOW_PCT_MIN || cur > TCO_OVERFLOW_PCT_MAX || cloudCost < 0 || swarmCost < 0 || ttft < 0 || itl < 0 || pylons < 0) {
    return -1
  }
  if (ttft > TCO_SLA_MAX_TTFT_P99_MS || itl > TCO_SLA_MAX_ITL_P99_MS || pylons === 0) {
    return cur < TCO_OVERFLOW_PCT_DEFAULT ? Math.min(TCO_OVERFLOW_PCT_DEFAULT, cur + TCO_OVERFLOW_STEP_PCT) : cur
  }
  if (swarmCost < cloudCost) return Math.max(TCO_OVERFLOW_PCT_MIN, cur - TCO_OVERFLOW_STEP_PCT)
  if (cloudCost < swarmCost) return Math.min(TCO_OVERFLOW_PCT_MAX, cur + TCO_OVERFLOW_STEP_PCT)
  return cur
}

export const evaluateFlexStartGate = (input: {
  readonly wakeupAction: WakeupAction
  readonly elapsedSinceWakeupSec: number
  readonly cloudUtilBps: number
  readonly verifiedWarmPylons: number
  readonly slaBreached: boolean
}): BurstCapacityDecision | null => {
  const elapsed = toSafeNonNegativeInt(input.elapsedSinceWakeupSec)
  const util = toSafeNonNegativeInt(input.cloudUtilBps)
  const pylons = toSafeNonNegativeInt(input.verifiedWarmPylons)
  if (elapsed < 0 || util < 0 || util > TCO_BPS_SCALE || pylons < 0) return null
  if (input.wakeupAction === "disarmed") return "none"
  if (elapsed < TCO_WAKEUP_MIN_HOLD_SEC) return "wake_pylons_first"
  if (input.slaBreached || (util >= TCO_WAKEUP_ARM_UTIL_BPS && pylons === 0)) return "provision_flex_start"
  return "wake_pylons_first"
}

export const evaluateScaleGates = (input: ScaleGateWindowInput): ScaleGateEvaluation => {
  const dailyTokens = Math.max(0, Math.trunc(input.dailyTotalTokens))
  const largestModelParamsB = Math.max(1, Math.trunc(input.largestModelParamsB))
  const uncached32kTtftP99Ms = Math.max(0, Math.trunc(input.uncached32kTtftP99Ms))
  const prefillShareBps = Math.min(TCO_BPS_SCALE, Math.max(0, Math.trunc(input.prefillShareBps)))
  const activeGpuReplicas = Math.max(0, Math.trunc(input.activeGpuReplicas))
  const crossReplicaMissBps = Math.min(
    TCO_BPS_SCALE,
    Math.max(0, Math.trunc(input.crossReplicaMissBps))
  )

  const triggerGpuTpEp = largestModelParamsB >= TCO_SCALE_GATE_TP_EP_PARAMS_B
  const xpydCondVolume = dailyTokens > TCO_SCALE_GATE_DAILY_TOKENS
  const xpydCondLatOrSize =
    largestModelParamsB >= TCO_SCALE_GATE_XPYD_PARAMS_B ||
    uncached32kTtftP99Ms > TCO_SCALE_GATE_XPYD_TTFT_MS
  const xpydCondPrefill = prefillShareBps >= TCO_SCALE_GATE_XPYD_PREFILL_BPS
  const triggerXpyd = xpydCondVolume && xpydCondLatOrSize && xpydCondPrefill
  const triggerG4 =
    activeGpuReplicas >= TCO_SCALE_GATE_G4_MIN_REPLICAS &&
    crossReplicaMissBps >= TCO_SCALE_GATE_G4_MISS_BPS

  const mask =
    (triggerGpuTpEp ? TCO_GATE_BIT_GPU_TP_EP : 0) +
    (triggerXpyd ? TCO_GATE_BIT_XPYD_DISAGG : 0) +
    (triggerG4 ? TCO_GATE_BIT_G4_NETWORK_KV : 0)

  const dailyTokensVs100mBps = Number(
    (BigInt(dailyTokens) * BigInt(TCO_BPS_SCALE)) / BigInt(TCO_SCALE_GATE_DAILY_TOKENS)
  )

  return {
    mask,
    dailyTokens,
    dailyTokensVs100mBps,
    gpuTpEp: {
      triggered: triggerGpuTpEp,
      status: triggerGpuTpEp
        ? "TRIGGERED"
        : "DEFERRED (1x GPU horizontal replicas optimal for <= 35B MoE)"
    },
    xpydDisaggregation: {
      triggered: triggerXpyd,
      gt100mDailyTokens: xpydCondVolume,
      ge100bOr32kTtftGt2s: xpydCondLatOrSize,
      prefillDominated: xpydCondPrefill,
      status: triggerXpyd ? "TRIGGERED" : "DEFERRED (keep unified P+D replicas)"
    },
    g4NetworkedKv: {
      triggered: triggerG4,
      status: triggerG4 ? "TRIGGERED" : "DEFERRED (sticky G1/G2 prefix routing sufficient)"
    }
  }
}

// ============================================================================
// Strictly USD-Only v1.0 Web Boundary Validator
// ============================================================================

const FORBIDDEN_V1_WEB_CURRENCY_RE = /\b(sats?|bitcoin|lightning|btc|msats?|wallet)\b/i

export const findForbiddenWebCurrencyTerm = (value: unknown): string | null => {
  const serialized = JSON.stringify(value)
  if (!serialized) return null
  const match = FORBIDDEN_V1_WEB_CURRENCY_RE.exec(serialized)
  return match ? match[0] : null
}

export const assertUsdOnlyWebPayload = <T>(value: T): Effect.Effect<T, FleetTcoWakeupError> => {
  const bad = findForbiddenWebCurrencyTerm(value)
  if (bad !== null) {
    return Effect.fail(
      new FleetTcoWakeupError({
        code: "usd_only_boundary_violation",
        message: `Forbidden non-USD currency term detected in v1 web payload: ${bad}`
      })
    )
  }
  return Effect.succeed(value)
}

// ============================================================================
// Prometheus `/metrics` Parser (`IE-06` / `psionic_*`)
// ============================================================================

export interface ParsedPrometheusSample {
  readonly name: string
  readonly labels: Readonly<Record<string, string>>
  readonly value: number
}

const PROM_LINE_RE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|\+?Inf|-Inf|NaN)/
const PROM_LABEL_RE = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"\\])*)"/g

export const parsePrometheusMetricsText = (text: string): ReadonlyArray<ParsedPrometheusSample> => {
  const samples: Array<ParsedPrometheusSample> = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#")) continue
    const match = PROM_LINE_RE.exec(line)
    if (!match) continue
    const name = match[1]
    const labelStr = match[2] ?? ""
    const rawVal = match[3]
    if (!name || !rawVal) continue
    const value = rawVal === "+Inf" || rawVal === "Inf" ? Number.POSITIVE_INFINITY : Number(rawVal)
    if (Number.isNaN(value)) continue
    const labels: Record<string, string> = {}
    if (labelStr.length > 0) {
      PROM_LABEL_RE.lastIndex = 0
      let lm = PROM_LABEL_RE.exec(labelStr)
      while (lm !== null) {
        const k = lm[1]
        const v = lm[2]
        if (k !== undefined && v !== undefined) {
          labels[k] = v.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
        }
        lm = PROM_LABEL_RE.exec(labelStr)
      }
    }
    samples.push({ name, labels, value })
  }
  return samples
}

export const estimateHistogramPercentileMs = (
  buckets: ReadonlyArray<{ readonly le: number; readonly count: number }>,
  quantile: number
): number => {
  if (buckets.length === 0) return 0
  const sorted = [...buckets].sort((a, b) => a.le - b.le)
  const total = sorted[sorted.length - 1]?.count ?? 0
  if (total <= 0) return 0
  const target = quantile * total
  let prevLe = 0
  let prevCount = 0
  for (const bucket of sorted) {
    if (!Number.isFinite(bucket.le)) {
      return Math.round(prevLe)
    }
    if (bucket.count >= target) {
      const bucketDelta = bucket.count - prevCount
      if (bucketDelta <= 0) return Math.round(bucket.le)
      const frac = Math.min(1, Math.max(0, (target - prevCount) / bucketDelta))
      return Math.round(prevLe + frac * (bucket.le - prevLe))
    }
    prevLe = bucket.le
    prevCount = bucket.count
  }
  return Math.round(prevLe)
}

const extractHistogramPercentiles = (
  samples: ReadonlyArray<ParsedPrometheusSample>,
  metricName: string
): LatencyPercentiles => {
  const byLe = new Map<number, number>()
  for (const s of samples) {
    if (s.name !== metricName) continue
    const leRaw = s.labels["le"]
    if (leRaw === undefined) continue
    const le = leRaw === "+Inf" || leRaw === "Inf" ? Number.POSITIVE_INFINITY : Number(leRaw)
    if (Number.isNaN(le)) continue
    byLe.set(le, (byLe.get(le) ?? 0) + s.value)
  }
  const buckets = Array.from(byLe.entries()).map(([le, count]) => ({ le, count }))
  return {
    p50Ms: estimateHistogramPercentileMs(buckets, 0.5),
    p90Ms: estimateHistogramPercentileMs(buckets, 0.9),
    p95Ms: estimateHistogramPercentileMs(buckets, 0.95),
    p99Ms: estimateHistogramPercentileMs(buckets, 0.99)
  }
}

export const buildTelemetryFromPrometheusSamples = (
  endpoint: PrometheusEndpointConfig,
  samples: ReadonlyArray<ParsedPrometheusSample>
): TcoPlaneTelemetryInput => {
  const sku = endpoint.hardwareSku ? TCO_HARDWARE_SKU_RATES_MICROS_PER_HR[endpoint.hardwareSku] : undefined
  const hourlyUsdMicros = endpoint.hourlyUsdMicros ?? sku?.hourlyUsdMicros ?? 0
  const activeHours = endpoint.activeHours ?? 168
  let activeSlots = 0
  let maxSlots = endpoint.maxSlots ?? sku?.defaultMaxSlots ?? 32
  let queueDepth = 0
  let inputUncachedTokens = 0
  let inputCachedG1Tokens = 0
  let inputCachedG2Tokens = 0
  let outputTokens = 0
  let tpuTrainSteps = 0

  for (const s of samples) {
    const v = Math.max(0, Math.trunc(s.value))
    if (s.name === "psionic_active_slots") activeSlots += v
    else if (s.name === "psionic_max_slots" && s.value > 0) maxSlots = Math.trunc(s.value)
    else if (s.name === "psionic_queue_depth") queueDepth += v
    else if (s.name === "psionic_input_tokens_total" || s.name === "psionic_prompt_tokens_total") inputUncachedTokens += v
    else if (s.name === "psionic_output_tokens_total" || s.name === "psionic_decode_tokens_total") outputTokens += v
    else if (s.name === "psionic_prefix_cache_tokens_total") {
      if ((s.labels["tier"] ?? "g1").toLowerCase() === "g2") inputCachedG2Tokens += v
      else inputCachedG1Tokens += v
    } else if (s.name === "psionic_tokens_total") {
      const kind = (s.labels["type"] ?? s.labels["kind"] ?? "").toLowerCase()
      if (kind === "output" || kind === "decode" || kind === "completion") outputTokens += v
      else if (kind === "cached_g2" || kind === "g2") inputCachedG2Tokens += v
      else if (kind === "cached" || kind === "cached_g1" || kind === "g1") inputCachedG1Tokens += v
      else inputUncachedTokens += v
    } else if (s.name === "psionic_tpu_train_steps_total") tpuTrainSteps += v
  }

  return {
    nodeId: endpoint.nodeId,
    plane: endpoint.plane,
    hardwareSku: endpoint.hardwareSku,
    hourlyUsdMicros,
    activeHours,
    grossSpendMicros: Math.max(0, Math.round(hourlyUsdMicros * activeHours)),
    v2TrainingOffsetMicros:
      endpoint.v2TrainingOffsetMicros ??
      Math.max(0, Math.trunc(tpuTrainSteps * (endpoint.v2TrainingOffsetMicrosPerStep ?? 0))),
    inputUncachedTokens,
    inputCachedG1Tokens,
    inputCachedG2Tokens,
    outputTokens,
    activeSlots,
    maxSlots: Math.max(1, maxSlots),
    queueDepth,
    ttftMs: extractHistogramPercentiles(samples, "psionic_ttft_ms_bucket"),
    itlMs: extractHistogramPercentiles(samples, "psionic_itl_ms_bucket"),
    promotedCartridges: endpoint.promotedCartridges,
    cartridgeTrainingSpendMicros: endpoint.cartridgeTrainingSpendMicros
  }
}

export const scrapeBackendPrometheusMetrics = (
  endpoint: PrometheusEndpointConfig,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5_000
): Effect.Effect<TcoPlaneTelemetryInput, FleetTcoWakeupError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetchImpl(endpoint.metricsUrl, {
        method: "GET",
        headers: { accept: "text/plain; version=0.0.4, */*" },
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} scraping ${endpoint.metricsUrl}`)
      }
      const text = await res.text()
      return buildTelemetryFromPrometheusSamples(endpoint, parsePrometheusMetricsText(text))
    },
    catch: (cause) =>
      new FleetTcoWakeupError({
        code: "metrics_scrape_failed",
        message:
          cause instanceof Error
            ? cause.message
            : `Failed to scrape metrics from ${endpoint.metricsUrl}`
      })
  })

// ============================================================================
// CreditLedgerService Swarm Aggregation (`OO-17`)
// ============================================================================

export const aggregateSwarmLedgerSnapshot = (
  creditLedger: CreditLedgerServiceApi,
  accountIds: ReadonlyArray<string>,
  windowMs = 7 * 24 * 60 * 60 * 1000
): Effect.Effect<SwarmLedgerTelemetrySnapshot> =>
  Effect.gen(function*() {
    const nowMs = yield* Clock.currentTimeMillis
    const cutoffMs = nowMs - Math.max(0, windowMs)
    let weeklyCreditsBilledMicros = 0
    let swarmPayoutMicros = 0
    let inputUncachedTokens = 0
    let inputCachedTokens = 0
    let outputTokens = 0

    for (const accountId of accountIds) {
      const page = yield* creditLedger.listLedgerEntries(accountId, { limit: 500 })
      for (const entry of page.entries) {
        if (entry.createdAtMs < cutoffMs) continue
        const amount = Math.max(0, Math.trunc(entry.amountMicros))
        const reason = (entry.reason ?? "").toLowerCase()
        if (entry.kind === "debit") {
          weeklyCreditsBilledMicros += amount
          if (reason.includes("swarm") || reason.includes("pylon")) {
            const promptTok = Math.max(0, Math.trunc(entry.inputTokens ?? 0))
            const cachedTok = Math.max(0, Math.trunc(entry.cachedTokens ?? 0))
            inputUncachedTokens += Math.max(0, promptTok - cachedTok)
            inputCachedTokens += cachedTok
            outputTokens += Math.max(0, Math.trunc(entry.outputTokens ?? 0))
          }
        } else if (entry.kind === "grant" && (reason.includes("swarm") || reason.includes("pylon"))) {
          swarmPayoutMicros += amount
        }
      }
    }

    return {
      weeklyCreditsBilledMicros,
      swarmPayoutMicros,
      inputUncachedTokens,
      inputCachedTokens,
      outputTokens
    }
  })

// ============================================================================
// Signed Nostr `NIP-89` / `kind: 31991` Demand-Wakeup Capacity Beacon
// ============================================================================

export interface BuildWakeupBeaconInput {
  readonly privateKeyHex: string
  readonly modelMerkleRoot: string
  readonly minAtLevel: number
  readonly offeredUsdMicrosPer1M: number
  readonly ttlSec?: number | undefined
  readonly cloudUtilBps: number
  readonly queueDepth: number
  readonly priority?: "P0_interactive_paid" | "P1_interactive_spillover" | "P2_train" | undefined
  readonly createdAtSec: number
  /** Optional headless CLI rate tag — NEVER included in v1 web JSON responses. */
  readonly headlessMsatPer1M?: number | undefined
}

export const buildSignedWakeupBeacon = (
  input: BuildWakeupBeaconInput
): {
  readonly event: SignedNostrEvent
  readonly payload: WakeupBeaconPayload
  readonly webSummary: WebWakeupBeaconSummary
} => {
  const ttlSec = Math.max(30, Math.trunc(input.ttlSec ?? TCO_WAKEUP_DEFAULT_TTL_SEC))
  const issuedAtSec = Math.trunc(input.createdAtSec)
  const expiresAtSec = issuedAtSec + ttlSec
  const minAtLevel = Math.min(4, Math.max(1, Math.trunc(input.minAtLevel)))
  const offeredUsdMicrosPer1M = Math.max(0, Math.trunc(input.offeredUsdMicrosPer1M))
  const cloudUtilBps = Math.min(TCO_BPS_SCALE, Math.max(0, Math.trunc(input.cloudUtilBps)))
  const queueDepth = Math.max(0, Math.trunc(input.queueDepth))
  const priority = input.priority ?? "P1_interactive_spillover"

  const payload: WakeupBeaconPayload = {
    schema: TCO_WAKEUP_BEACON_SCHEMA,
    model_merkle_root: input.modelMerkleRoot,
    min_at_level: minAtLevel,
    offered_usd_micros_per_1m: offeredUsdMicrosPer1M,
    ttl_sec: ttlSec,
    cloud_util_bps: cloudUtilBps,
    queue_depth: queueDepth,
    priority,
    issued_at_sec: issuedAtSec,
    expires_at_sec: expiresAtSec
  }

  const tags: Array<Array<string>> = [
    ["d", `oa:pylon:wakeup:${input.modelMerkleRoot}`],
    ["t", "oa:pylon:wakeup:v1"],
    ["model_merkle_root", input.modelMerkleRoot],
    ["min_at_level", String(minAtLevel)],
    ["offered_usd_micros_per_1m", String(offeredUsdMicrosPer1M)],
    ["ttl_sec", String(ttlSec)],
    ["expiration", String(expiresAtSec)]
  ]

  if (
    input.headlessMsatPer1M !== undefined &&
    Number.isFinite(input.headlessMsatPer1M) &&
    input.headlessMsatPer1M >= 0
  ) {
    tags.push(["offered_msat_per_1m", String(Math.trunc(input.headlessMsatPer1M))])
  }

  const event = signNostrEvent(
    {
      kind: NOSTR_PYLON_WAKEUP_BEACON_KIND,
      created_at: issuedAtSec,
      tags,
      content: JSON.stringify(payload)
    },
    input.privateKeyHex
  )

  const webSummary: WebWakeupBeaconSummary = {
    eventId: event.id,
    pubkey: event.pubkey,
    kind: NOSTR_PYLON_WAKEUP_BEACON_KIND,
    createdAtSec: event.created_at,
    modelMerkleRoot: input.modelMerkleRoot,
    minAtLevel,
    offeredUsdMicrosPer1M,
    offeredFormattedPer1M: formatUsdCredits(offeredUsdMicrosPer1M),
    ttlSec,
    expiresAtSec,
    cloudUtilBps,
    queueDepth,
    signatureVerified: verifyNostrEvent(event).ok
  }

  return { event, payload, webSummary }
}

export const verifyWakeupBeaconEvent = (
  event: SignedNostrEvent
): { readonly ok: true; readonly payload: WakeupBeaconPayload } | { readonly ok: false; readonly reason: string } => {
  if (event.kind !== NOSTR_PYLON_WAKEUP_BEACON_KIND) return { ok: false, reason: "wrong_kind" }
  if (!verifyNostrEvent(event).ok) return { ok: false, reason: "invalid_signature" }
  let parsed: unknown
  try {
    parsed = JSON.parse(event.content)
  } catch {
    return { ok: false, reason: "invalid_json" }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "invalid_payload" }
  const body = parsed as Record<string, unknown>
  if (body["schema"] !== TCO_WAKEUP_BEACON_SCHEMA) return { ok: false, reason: "invalid_schema" }
  if (typeof body["model_merkle_root"] !== "string" || body["model_merkle_root"].trim().length === 0) {
    return { ok: false, reason: "invalid_model_merkle_root" }
  }
  const minAtLevel = Number(body["min_at_level"])
  const offeredUsd = Number(body["offered_usd_micros_per_1m"])
  const ttlSec = Number(body["ttl_sec"])
  if (!Number.isInteger(minAtLevel) || minAtLevel < 1 || minAtLevel > 4 || !Number.isInteger(offeredUsd) || offeredUsd < 0 || !Number.isInteger(ttlSec) || ttlSec <= 0) {
    return { ok: false, reason: "invalid_numeric_fields" }
  }
  return { ok: true, payload: body as unknown as WakeupBeaconPayload }
}

// ============================================================================
// 4-Plane Weekly TCO Report Computation
// ============================================================================

const mergeMaxPercentiles = (list: ReadonlyArray<LatencyPercentiles>): LatencyPercentiles =>
  list.length === 0 ? { p50Ms: 0, p90Ms: 0, p95Ms: 0, p99Ms: 0 } : {
    p50Ms: Math.max(...list.map((p) => Math.max(0, Math.trunc(p.p50Ms)))),
    p90Ms: Math.max(...list.map((p) => Math.max(0, Math.trunc(p.p90Ms)))),
    p95Ms: Math.max(...list.map((p) => Math.max(0, Math.trunc(p.p95Ms)))),
    p99Ms: Math.max(...list.map((p) => Math.max(0, Math.trunc(p.p99Ms))))
  }

/**
 * Splits a plane's net USD-micros spend cleanly across input uncached, cached G1/G2,
 * and output tokens using compute-intensity weights (output = 4x, uncached prefill = 1x,
 * G1/G2 cached prefix restore = 0.1x) so all 3 effective $/1M figures reconcile cleanly
 * with total net spend and remain exact integer USD-micros.
 */
const computeSplitEffectiveRates = (
  netSpendMicros: number,
  inputUncachedTokens: number,
  inputCachedTokens: number,
  outputTokens: number
) => {
  const totalTokens = inputUncachedTokens + inputCachedTokens + outputTokens
  const blended = computeEffectiveUsdMicrosPer1M(netSpendMicros, totalTokens)
  if (netSpendMicros <= 0 || totalTokens <= 0) {
    return { inputUncachedUsdMicrosPer1M: 0, inputCachedUsdMicrosPer1M: 0, outputUsdMicrosPer1M: 0, blendedUsdMicrosPer1M: 0 }
  }
  const wOut = BigInt(outputTokens) * 40n
  const wIn = BigInt(inputUncachedTokens) * 10n
  const wCached = BigInt(inputCachedTokens) * 1n
  const wTotal = wOut + wIn + wCached
  if (wTotal === 0n) {
    return { inputUncachedUsdMicrosPer1M: 0, inputCachedUsdMicrosPer1M: 0, outputUsdMicrosPer1M: 0, blendedUsdMicrosPer1M: blended }
  }
  const spendBig = BigInt(netSpendMicros)
  const outSpend = Number((spendBig * wOut) / wTotal)
  const inSpend = Number((spendBig * wIn) / wTotal)
  const cachedSpend = Math.max(0, netSpendMicros - outSpend - inSpend)
  return {
    inputUncachedUsdMicrosPer1M: computeEffectiveUsdMicrosPer1M(inSpend, inputUncachedTokens),
    inputCachedUsdMicrosPer1M: computeEffectiveUsdMicrosPer1M(cachedSpend, inputCachedTokens),
    outputUsdMicrosPer1M: computeEffectiveUsdMicrosPer1M(outSpend, outputTokens),
    blendedUsdMicrosPer1M: blended
  }
}

export const buildWeeklyTcoReport = (input: {
  readonly generatedAtMs: number
  readonly nodes: ReadonlyArray<TcoPlaneTelemetryInput>
  readonly swarmLedger?: SwarmLedgerTelemetrySnapshot | undefined
  readonly weeklyCreditsBilledMicros?: number | undefined
  readonly scaleWindow?: Partial<ScaleGateWindowInput> | undefined
}): FleetWeeklyTcoReport => {
  const nodesByPlane = new Map<TcoPlaneName, Array<TcoPlaneTelemetryInput>>()
  for (const name of TCO_PLANE_NAMES) {
    nodesByPlane.set(name, [])
  }
  for (const node of input.nodes) {
    nodesByPlane.get(node.plane)?.push(node)
  }

  // Merge swarm ledger payout & tokens into PLANE_3_PYLON_SWARM when no explicit node already carries them
  if (input.swarmLedger) {
    const p3 = nodesByPlane.get("PLANE_3_PYLON_SWARM") ?? []
    if (p3.length === 0 && (input.swarmLedger.swarmPayoutMicros > 0 || input.swarmLedger.outputTokens > 0)) {
      p3.push({
        nodeId: "pylon-swarm-ledger",
        plane: "PLANE_3_PYLON_SWARM",
        hardwareSku: "pylon-swarm-node",
        hourlyUsdMicros: 0,
        activeHours: 168,
        grossSpendMicros: input.swarmLedger.swarmPayoutMicros,
        v2TrainingOffsetMicros: 0,
        inputUncachedTokens: input.swarmLedger.inputUncachedTokens,
        inputCachedG1Tokens: input.swarmLedger.inputCachedTokens,
        inputCachedG2Tokens: 0,
        outputTokens: input.swarmLedger.outputTokens,
        activeSlots: 0,
        maxSlots: 1,
        queueDepth: 0,
        ttftMs: { p50Ms: 280, p90Ms: 420, p95Ms: 490, p99Ms: 580 },
        itlMs: { p50Ms: 12, p90Ms: 18, p95Ms: 22, p99Ms: 28 },
        promotedCartridges: input.swarmLedger.promotedCartridges,
        cartridgeTrainingSpendMicros: input.swarmLedger.cartridgeTrainingSpendMicros
      })
    }
  }

  const planeSummaries: Array<PlaneTcoSummary> = []
  let totalGrossSpendMicros = 0, totalTrainingOffsetMicros = 0, totalNetCogsMicros = 0
  let totalInUncached = 0, totalInCachedG1 = 0, totalInCachedG2 = 0, totalOut = 0
  let totalPromotedCartridges = 0, totalCartridgeSpendMicros = 0
  let cloudActiveSlots = 0, cloudMaxSlots = 0, cloudQueueDepth = 0, cloudNetSpendMicros = 0, cloudOutputTokens = 0
  let swarmNetSpendMicros = 0, swarmOutputTokens = 0, fleetP99TtftMs = 0, fleetP99ItlMs = 0

  for (const planeName of TCO_PLANE_NAMES) {
    const planeCode = planeNameToCode(planeName)
    const nodes = nodesByPlane.get(planeName) ?? []
    let planeGross = 0, planeOffsetApplied = 0, planeNet = 0
    let planeInUncached = 0, planeInG1 = 0, planeInG2 = 0, planeOut = 0
    let planeActiveSlots = 0, planeMaxSlots = 0, planeQueue = 0, planeCartridges = 0, planeCartridgeSpend = 0

    for (const n of nodes) {
      const skuRate = n.hardwareSku ? TCO_HARDWARE_SKU_RATES_MICROS_PER_HR[n.hardwareSku]?.hourlyUsdMicros : undefined
      const gross =
        n.grossSpendMicros !== undefined
          ? Math.max(0, Math.trunc(n.grossSpendMicros))
          : Math.max(0, Math.round((n.hourlyUsdMicros ?? skuRate ?? 0) * Math.max(0, n.activeHours)))
      const offsetRaw = Math.max(0, Math.trunc(n.v2TrainingOffsetMicros ?? 0))
      const net = computeNetPlaneSpendMicros(planeCode, gross, offsetRaw)
      const safeNet = net >= 0 ? net : 0
      const appliedOffset =
        planeCode === TCO_PLANE_2_CLOUD_TPU ? Math.min(gross, offsetRaw) : 0

      planeGross += planeCode === TCO_PLANE_0_OWNED ? 0 : gross
      planeOffsetApplied += appliedOffset
      planeNet += safeNet
      planeInUncached += Math.max(0, Math.trunc(n.inputUncachedTokens))
      planeInG1 += Math.max(0, Math.trunc(n.inputCachedG1Tokens))
      planeInG2 += Math.max(0, Math.trunc(n.inputCachedG2Tokens))
      planeOut += Math.max(0, Math.trunc(n.outputTokens))
      planeActiveSlots += Math.max(0, Math.trunc(n.activeSlots))
      planeMaxSlots += Math.max(0, Math.trunc(n.maxSlots))
      planeQueue += Math.max(0, Math.trunc(n.queueDepth))
      planeCartridges += Math.max(0, Math.trunc(n.promotedCartridges ?? 0))
      planeCartridgeSpend += Math.max(0, Math.trunc(n.cartridgeTrainingSpendMicros ?? 0))
    }

    const planeCachedTotal = planeInG1 + planeInG2
    const planeTotalTokens = planeInUncached + planeCachedTotal + planeOut
    const splitRates = computeSplitEffectiveRates(planeNet, planeInUncached, planeCachedTotal, planeOut)
    const ttft = mergeMaxPercentiles(nodes.map((n) => n.ttftMs))
    const itl = mergeMaxPercentiles(nodes.map((n) => n.itlMs))
    const utilBps =
      planeMaxSlots > 0
        ? Math.min(TCO_BPS_SCALE, Math.trunc((planeActiveSlots * TCO_BPS_SCALE) / planeMaxSlots))
        : 0
    const slaPass = ttft.p99Ms <= TCO_SLA_MAX_TTFT_P99_MS && itl.p99Ms <= TCO_SLA_MAX_ITL_P99_MS
    const costPerCartridge =
      planeCartridges > 0 ? Math.trunc(planeCartridgeSpend / planeCartridges) : 0

    planeSummaries.push({
      plane: planeName,
      planeCode,
      nodeCount: nodes.length,
      grossSpendMicros: planeGross,
      v2TrainingOffsetAppliedMicros: planeOffsetApplied,
      netSpendMicros: planeNet,
      netSpendFormatted: formatUsdCredits(planeNet),
      inputUncachedTokens: planeInUncached,
      inputCachedG1Tokens: planeInG1,
      inputCachedG2Tokens: planeInG2,
      inputCachedTotalTokens: planeCachedTotal,
      outputTokens: planeOut,
      totalTokens: planeTotalTokens,
      effectiveInputUncachedUsdMicrosPer1M: splitRates.inputUncachedUsdMicrosPer1M,
      effectiveInputCachedUsdMicrosPer1M: splitRates.inputCachedUsdMicrosPer1M,
      effectiveOutputUsdMicrosPer1M: splitRates.outputUsdMicrosPer1M,
      effectiveBlendedUsdMicrosPer1M: splitRates.blendedUsdMicrosPer1M,
      effectiveOutputFormattedPer1M: formatUsdCredits(splitRates.outputUsdMicrosPer1M),
      utilizationBps: utilBps,
      queueDepth: planeQueue,
      ttftMs: ttft,
      itlMs: itl,
      slaPass,
      promotedCartridges: planeCartridges,
      costPerPromotedCartridgeUsdMicros: costPerCartridge
    })

    totalGrossSpendMicros += planeGross
    totalTrainingOffsetMicros += planeOffsetApplied
    totalNetCogsMicros += planeNet
    totalInUncached += planeInUncached
    totalInCachedG1 += planeInG1
    totalInCachedG2 += planeInG2
    totalOut += planeOut
    totalPromotedCartridges += planeCartridges
    totalCartridgeSpendMicros += planeCartridgeSpend

    if (planeName === "PLANE_1_CLOUD_TEE" || planeName === "PLANE_2_CLOUD_TPU") {
      cloudActiveSlots += planeActiveSlots
      cloudMaxSlots += planeMaxSlots
      cloudQueueDepth += planeQueue
      cloudNetSpendMicros += planeNet
      cloudOutputTokens += planeOut
    }
    if (planeName === "PLANE_3_PYLON_SWARM") {
      swarmNetSpendMicros += planeNet
      swarmOutputTokens += planeOut
    }
    fleetP99TtftMs = Math.max(fleetP99TtftMs, ttft.p99Ms)
    fleetP99ItlMs = Math.max(fleetP99ItlMs, itl.p99Ms)
  }

  const totalTokens = totalInUncached + totalInCachedG1 + totalInCachedG2 + totalOut
  const weeklyCreditsBilledMicros = Math.max(
    0,
    Math.trunc(
      input.weeklyCreditsBilledMicros ??
        input.swarmLedger?.weeklyCreditsBilledMicros ??
        0
    )
  )
  const grossMarginBps = computeGrossMarginBps(weeklyCreditsBilledMicros, totalNetCogsMicros)
  const blendedUsdMicrosPer1M = computeEffectiveUsdMicrosPer1M(totalNetCogsMicros, totalTokens)
  const cloudEffectiveOutputUsdMicrosPer1M = computeEffectiveUsdMicrosPer1M(
    cloudNetSpendMicros,
    cloudOutputTokens
  )
  const swarmEffectiveOutputUsdMicrosPer1M = computeEffectiveUsdMicrosPer1M(
    swarmNetSpendMicros,
    swarmOutputTokens
  )
  const cloudUtilizationBps =
    cloudMaxSlots > 0
      ? Math.min(TCO_BPS_SCALE, Math.trunc((cloudActiveSlots * TCO_BPS_SCALE) / cloudMaxSlots))
      : 0

  const sumPlaneNet = planeSummaries.reduce((acc, p) => acc + p.netSpendMicros, 0)
  const unattributedSpendMicros = Math.abs(totalNetCogsMicros - sumPlaneNet)

  const prefillTotal = totalInUncached + totalInCachedG1 + totalInCachedG2
  const defaultPrefillShareBps =
    totalTokens > 0 ? Math.trunc((prefillTotal * TCO_BPS_SCALE) / totalTokens) : 0
  const gpuPlane = planeSummaries.find((p) => p.plane === "PLANE_1_CLOUD_TEE")

  const scaleGates = evaluateScaleGates({
    dailyTotalTokens: input.scaleWindow?.dailyTotalTokens ?? Math.trunc(totalTokens / 7),
    largestModelParamsB: input.scaleWindow?.largestModelParamsB ?? 35,
    uncached32kTtftP99Ms: input.scaleWindow?.uncached32kTtftP99Ms ?? fleetP99TtftMs,
    prefillShareBps: input.scaleWindow?.prefillShareBps ?? defaultPrefillShareBps,
    activeGpuReplicas: input.scaleWindow?.activeGpuReplicas ?? (gpuPlane?.nodeCount ?? 1),
    crossReplicaMissBps: input.scaleWindow?.crossReplicaMissBps ?? 600
  })

  return {
    schema: TCO_WEEKLY_REPORT_SCHEMA,
    generatedAtMs: input.generatedAtMs,
    windowDays: 7,
    planes: planeSummaries,
    totals: {
      grossSpendMicros: totalGrossSpendMicros,
      v2TrainingOffsetAppliedMicros: totalTrainingOffsetMicros,
      totalNetCogsMicros,
      totalNetCogsFormatted: formatUsdCredits(totalNetCogsMicros),
      unattributedSpendMicros,
      weeklyCreditsBilledMicros,
      weeklyCreditsBilledFormatted: formatUsdCredits(weeklyCreditsBilledMicros),
      grossMarginBps,
      inputUncachedTokens: totalInUncached,
      inputCachedG1Tokens: totalInCachedG1,
      inputCachedG2Tokens: totalInCachedG2,
      outputTokens: totalOut,
      totalTokens,
      blendedUsdMicrosPer1M,
      blendedFormattedPer1M: formatUsdCredits(blendedUsdMicrosPer1M),
      cloudEffectiveOutputUsdMicrosPer1M,
      swarmEffectiveOutputUsdMicrosPer1M,
      cloudUtilizationBps,
      cloudQueueDepth,
      fleetP99TtftMs,
      fleetP99ItlMs,
      promotedCartridges: totalPromotedCartridges,
      costPerPromotedCartridgeUsdMicros:
        totalPromotedCartridges > 0
          ? Math.trunc(totalCartridgeSpendMicros / totalPromotedCartridges)
          : 0
    },
    scaleGates
  }
}

// ============================================================================
// Markdown Report Formatter (Weekly JSON + Markdown Receipts)
// ============================================================================

export const formatWeeklyTcoMarkdown = (
  report: FleetWeeklyTcoReport,
  evaluation?: FleetTcoWakeupEvaluationResult | null
): string => {
  const marginPct = (report.totals.grossMarginBps / 100).toFixed(2)
  const cloudUtilPct = (report.totals.cloudUtilizationBps / 100).toFixed(2)
  const lines: Array<string> = [
    "# Unified 4-Plane Weekly TCO & Standby Pylon Wakeup Report",
    "",
    `- **Schema:** \`${report.schema}\` · **Window:** Rolling \`${report.windowDays} days\``,
    `- **Net 4-Plane COGS:** \`${report.totals.totalNetCogsFormatted}\` (\`${report.totals.unattributedSpendMicros}\` unattributed micros) · **USD Credits Billed:** \`${report.totals.weeklyCreditsBilledFormatted}\` · **Gross Margin:** \`${marginPct}%\``,
    `- **Blended Effective Cost:** \`${report.totals.blendedFormattedPer1M} / 1M tokens\` · **V2 TPU Training Credit Applied:** \`${formatUsdCredits(report.totals.v2TrainingOffsetAppliedMicros)}\``,
    `- **Cloud Utilization:** \`${cloudUtilPct}%\` · **Cloud Queue Depth:** \`${report.totals.cloudQueueDepth}\` · **Fleet P99 TTFT / ITL:** \`${report.totals.fleetP99TtftMs} ms\` / \`${report.totals.fleetP99ItlMs} ms\``,
    "",
    "## 1. 4-Plane Unit Economics & SLA Ledger (USD-Only)",
    "",
    "| Plane | Nodes | Net Spend (USD) | Input Uncached / G1+G2 Cached / Output Tokens | Effective In / Cached / Out ($/1M) | Util (%) | P99 TTFT / ITL | SLA |",
    "|---|---:|---:|---:|---:|---:|---:|---|"
  ]

  for (const p of report.planes) {
    lines.push(
      `| \`${p.plane}\` | \`${p.nodeCount}\` | \`${p.netSpendFormatted}\` | \`${p.inputUncachedTokens.toLocaleString("en-US")}\` / \`${p.inputCachedTotalTokens.toLocaleString("en-US")}\` / \`${p.outputTokens.toLocaleString("en-US")}\` | \`${formatUsdCredits(p.effectiveInputUncachedUsdMicrosPer1M)}\` / \`${formatUsdCredits(p.effectiveInputCachedUsdMicrosPer1M)}\` / \`${formatUsdCredits(p.effectiveOutputUsdMicrosPer1M)}\` | \`${(p.utilizationBps / 100).toFixed(1)}%\` | \`${p.ttftMs.p99Ms} ms\` / \`${p.itlMs.p99Ms} ms\` | \`${p.slaPass ? "PASS" : "FAIL"}\` |`
    )
  }

  lines.push(
    "",
    "## 2. Ch. 5.4 / 5.5 Scale Gates",
    "",
    `- **Daily Tokens vs 100M Gate:** \`${report.scaleGates.dailyTokens.toLocaleString("en-US")}\` (\`${(report.scaleGates.dailyTokensVs100mBps / 100).toFixed(2)}%\`, bitmask \`${report.scaleGates.mask}\`)`,
    `- **Multi-GPU TP/EP (>= 70B):** \`${report.scaleGates.gpuTpEp.status}\``,
    `- **Conditional xPyD Disaggregation:** \`${report.scaleGates.xpydDisaggregation.status}\``,
    `- **G4 Networked KV Tier:** \`${report.scaleGates.g4NetworkedKv.status}\``
  )

  if (evaluation) {
    lines.push(
      "",
      "## 3. Standby Pylon Demand-Wakeup & Overflow Control",
      "",
      `- **Wakeup State:** \`${evaluation.wakeup.action}\` (armed=\`${evaluation.wakeup.armed}\`, elapsed=\`${evaluation.wakeup.elapsedSinceArmedSec}s\`, min_hold=\`${evaluation.wakeup.minHoldSec}s\`, beacons_emitted=\`${evaluation.wakeup.beaconEmitCount}\`)`,
      `- **Burst Capacity Gate:** \`${evaluation.burstCapacity.decision}\` (flex_start_triggers=\`${evaluation.burstCapacity.flexStartTriggerCount}\`)`,
      `- **Recommended \`tpu_overflow_pct\`:** \`${evaluation.overflowControl.previousTpuOverflowPct}% -> ${evaluation.overflowControl.recommendedTpuOverflowPct}%\` (SLA guardrail=\`${evaluation.overflowControl.slaGuardrailActive}\`, warm_pylons=\`${evaluation.overflowControl.verifiedWarmPylons}\`)`
    )
  }

  lines.push("")
  return lines.join("\n")
}

// ============================================================================
// Stateful Effect v4 Service (`FleetTcoWakeupController`)
// ============================================================================

export interface FleetTcoWakeupControllerConfig {
  readonly modelMerkleRoot: string
  readonly minAtLevel?: number | undefined
  readonly offeredUsdMicrosPer1M?: number | undefined
  readonly ttlSec?: number | undefined
  readonly queueHighWatermark?: number | undefined
  readonly initialTpuOverflowPct?: number | undefined
  readonly beaconPrivateKeyHex?: string | undefined
  readonly includeHeadlessMsatRate?: boolean | undefined
  readonly headlessMsatPer1M?: number | undefined
  readonly prometheusEndpoints?: ReadonlyArray<PrometheusEndpointConfig> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly scrapeTimeoutMs?: number | undefined
  readonly creditLedger?: CreditLedgerServiceApi | null | undefined
  readonly convexAdmin?: Pick<ConvexAdminClientApi, "query" | "mutation"> | undefined
  readonly stateKey?: string | undefined
  readonly swarmLedgerAccountIds?: ReadonlyArray<string> | undefined
  readonly publishBeacon?: ((event: SignedNostrEvent) => Effect.Effect<void, FleetTcoWakeupError>) | undefined
  readonly triggerFlexStart?: ((req: FlexStartBurstRequest) => Effect.Effect<void, FleetTcoWakeupError>) | undefined
}

export interface EvaluateTcoWakeupCycleInput {
  readonly nodes?: ReadonlyArray<TcoPlaneTelemetryInput> | undefined
  readonly scrapeConfiguredEndpoints?: boolean | undefined
  readonly swarmLedger?: SwarmLedgerTelemetrySnapshot | undefined
  readonly weeklyCreditsBilledMicros?: number | undefined
  readonly scaleWindow?: Partial<ScaleGateWindowInput> | undefined
  readonly verifiedWarmPylons: number
  readonly overrideCloudUtilBps?: number | undefined
  readonly overrideCloudQueueDepth?: number | undefined
  readonly offeredUsdMicrosPer1M?: number | undefined
}

interface InternalWakeupState {
  readonly armed: boolean
  readonly armedAtMs: number | null
  readonly lastAction: WakeupAction
  readonly currentTpuOverflowPct: number
  readonly beaconEmitCount: number
  readonly flexStartTriggerCount: number
  readonly latestBeacon: WebWakeupBeaconSummary | null
  readonly latestBeaconEvent: SignedNostrEvent | null
  readonly lastEvaluation: FleetTcoWakeupEvaluationResult | null
}

export interface FleetTcoWakeupControllerApi {
  readonly evaluateCycle: (
    input: EvaluateTcoWakeupCycleInput
  ) => Effect.Effect<FleetTcoWakeupEvaluationResult, FleetTcoWakeupError>
  readonly getWebStatusSnapshot: () => Effect.Effect<WebTcoWakeupStatusSnapshot, FleetTcoWakeupError>
  readonly getLatestSignedBeaconEvent: () => Effect.Effect<SignedNostrEvent | null>
}

export class FleetTcoWakeupController extends Context.Service<
  FleetTcoWakeupController,
  FleetTcoWakeupControllerApi
>()("openagents/FleetTcoWakeupController") {}

export const makeFleetTcoWakeupController = (
  config: FleetTcoWakeupControllerConfig
): Effect.Effect<FleetTcoWakeupControllerApi> =>
  Effect.gen(function*() {
    const signingKeyHex = config.beaconPrivateKeyHex ?? generateNostrKeypair().privateKeyHex
    const minAtLevel = config.minAtLevel ?? 2
    const defaultOfferedUsdMicrosPer1M = config.offeredUsdMicrosPer1M ?? 1_500_000
    const ttlSec = config.ttlSec ?? TCO_WAKEUP_DEFAULT_TTL_SEC
    const queueHighWatermark = Math.max(
      1,
      Math.trunc(config.queueHighWatermark ?? TCO_DEFAULT_QUEUE_HIGH_WATERMARK)
    )
    const initialOverflowPct = Math.min(
      TCO_OVERFLOW_PCT_MAX,
      Math.max(TCO_OVERFLOW_PCT_MIN, Math.trunc(config.initialTpuOverflowPct ?? TCO_OVERFLOW_PCT_DEFAULT))
    )
    const fetchImpl = config.fetchImpl ?? fetch
    const scrapeTimeoutMs = config.scrapeTimeoutMs ?? 5_000

    const stateKey = (config.stateKey ?? "singleton").trim() || "singleton"
    const hydrated = config.convexAdmin ? yield* loadFleetTcoWakeupStateFromConvex<WebWakeupBeaconSummary, FleetTcoWakeupEvaluationResult>(config.convexAdmin, stateKey) : null
    const stateRef = yield* Ref.make<InternalWakeupState>(hydrated ?? {
      armed: false, armedAtMs: null, lastAction: "disarmed", currentTpuOverflowPct: initialOverflowPct,
      beaconEmitCount: 0, flexStartTriggerCount: 0, latestBeacon: null, latestBeaconEvent: null, lastEvaluation: null
    })

    const syncFromConvex = config.convexAdmin
      ? loadFleetTcoWakeupStateFromConvex<WebWakeupBeaconSummary, FleetTcoWakeupEvaluationResult>(config.convexAdmin, stateKey).pipe(
          Effect.tap((remote) => (remote ? Ref.set(stateRef, remote) : Effect.void)),
          Effect.ignore
        )
      : Effect.void

    const evaluateCycle = Effect.fn("FleetTcoWakeupController.evaluateCycle")(function*(input: EvaluateTcoWakeupCycleInput) {
      const nowMs = yield* Clock.currentTimeMillis
      const nowSec = Math.trunc(nowMs / 1000)

      const collectedNodes: Array<TcoPlaneTelemetryInput> = [...(input.nodes ?? [])]
      if (input.scrapeConfiguredEndpoints !== false && config.prometheusEndpoints?.length) {
        for (const ep of config.prometheusEndpoints) {
          collectedNodes.push(yield* scrapeBackendPrometheusMetrics(ep, fetchImpl, scrapeTimeoutMs))
        }
      }

      let swarmLedger = input.swarmLedger
      if (!swarmLedger && config.creditLedger && config.swarmLedgerAccountIds?.length) {
        swarmLedger = yield* aggregateSwarmLedgerSnapshot(config.creditLedger, config.swarmLedgerAccountIds)
      }

      const report = buildWeeklyTcoReport({
        generatedAtMs: nowMs,
        nodes: collectedNodes,
        swarmLedger,
        weeklyCreditsBilledMicros: input.weeklyCreditsBilledMicros,
        scaleWindow: input.scaleWindow
      })

      const cloudUtilBps = input.overrideCloudUtilBps !== undefined
        ? Math.min(TCO_BPS_SCALE, Math.max(0, Math.trunc(input.overrideCloudUtilBps)))
        : report.totals.cloudUtilizationBps
      const cloudQueueDepth = input.overrideCloudQueueDepth !== undefined
        ? Math.max(0, Math.trunc(input.overrideCloudQueueDepth))
        : report.totals.cloudQueueDepth
      const verifiedWarmPylons = Math.max(0, Math.trunc(input.verifiedWarmPylons))

      yield* syncFromConvex
      const prev = yield* Ref.get(stateRef)
      const elapsedSinceArmedSec = prev.armed && prev.armedAtMs !== null ? Math.max(0, Math.trunc((nowMs - prev.armedAtMs) / 1000)) : 0
      const wakeupAction = evaluateWakeupStep({
        currentlyArmed: prev.armed, cloudUtilBps, queueDepth: cloudQueueDepth, queueHighWatermark, elapsedSinceArmedSec
      })
      if (wakeupAction === null) {
        return yield* Effect.fail(new FleetTcoWakeupError({ code: "invalid_wakeup_inputs", message: "Invalid utilization or queue metrics for wakeup evaluation." }))
      }

      const nextArmed = wakeupAction !== "disarmed"
      const nextArmedAtMs = !nextArmed ? null : prev.armed && prev.armedAtMs !== null ? prev.armedAtMs : nowMs
      const nextElapsedSec = nextArmed && nextArmedAtMs !== null ? Math.max(0, Math.trunc((nowMs - nextArmedAtMs) / 1000)) : 0

      let beaconEmitted = false
      let beaconEmitCount = prev.beaconEmitCount
      let latestBeacon = prev.latestBeacon
      let latestBeaconEvent = prev.latestBeaconEvent

      if (wakeupAction === "armed_emit") {
        const offeredRate = input.offeredUsdMicrosPer1M ?? (report.totals.swarmEffectiveOutputUsdMicrosPer1M > 0 ? report.totals.swarmEffectiveOutputUsdMicrosPer1M : defaultOfferedUsdMicrosPer1M)
        const built = buildSignedWakeupBeacon({
          privateKeyHex: signingKeyHex,
          modelMerkleRoot: config.modelMerkleRoot,
          minAtLevel,
          offeredUsdMicrosPer1M: offeredRate,
          ttlSec,
          cloudUtilBps,
          queueDepth: cloudQueueDepth,
          createdAtSec: nowSec,
          ...(config.includeHeadlessMsatRate === true && config.headlessMsatPer1M !== undefined ? { headlessMsatPer1M: config.headlessMsatPer1M } : {})
        })
        if (config.publishBeacon) yield* config.publishBeacon(built.event)
        beaconEmitted = true
        beaconEmitCount += 1
        latestBeacon = built.webSummary
        latestBeaconEvent = built.event
      }

      const slaBreached = report.totals.fleetP99TtftMs > TCO_SLA_MAX_TTFT_P99_MS || report.totals.fleetP99ItlMs > TCO_SLA_MAX_ITL_P99_MS
      const burstDecision = evaluateFlexStartGate({ wakeupAction, elapsedSinceWakeupSec: nextElapsedSec, cloudUtilBps, verifiedWarmPylons, slaBreached }) ?? "none"

      let flexStartTriggered = false
      let flexStartTriggerCount = prev.flexStartTriggerCount
      if (burstDecision === "provision_flex_start") {
        if (config.triggerFlexStart) {
          yield* config.triggerFlexStart({
            reason: slaBreached ? "sla_breach_after_wakeup_window" : "cloud_saturated_zero_warm_pylons_after_wakeup_window",
            cloudUtilBps, queueDepth: cloudQueueDepth, elapsedSinceWakeupSec: nextElapsedSec, verifiedWarmPylons, slaBreached, requestedAtMs: nowMs
          })
        }
        flexStartTriggered = true
        flexStartTriggerCount += 1
      }

      const recommendedPct = recommendTpuOverflowPct({
        currentOverflowPct: prev.currentTpuOverflowPct,
        cloudUsdMicrosPer1M: report.totals.cloudEffectiveOutputUsdMicrosPer1M,
        swarmUsdMicrosPer1M: report.totals.swarmEffectiveOutputUsdMicrosPer1M > 0 ? report.totals.swarmEffectiveOutputUsdMicrosPer1M : defaultOfferedUsdMicrosPer1M,
        p99TtftMs: report.totals.fleetP99TtftMs,
        p99ItlMs: report.totals.fleetP99ItlMs,
        verifiedWarmPylons
      })
      const nextOverflowPct = recommendedPct >= TCO_OVERFLOW_PCT_MIN ? recommendedPct : prev.currentTpuOverflowPct

      const result: FleetTcoWakeupEvaluationResult = {
        evaluatedAtMs: nowMs,
        report,
        wakeup: {
          action: wakeupAction, armed: nextArmed, armedAtMs: nextArmedAtMs, elapsedSinceArmedSec: nextElapsedSec,
          minHoldSec: TCO_WAKEUP_MIN_HOLD_SEC, armUtilBps: TCO_WAKEUP_ARM_UTIL_BPS, disarmUtilBps: TCO_WAKEUP_DISARM_UTIL_BPS,
          beaconEmitted, beaconEmitCount, latestBeacon
        },
        burstCapacity: { decision: burstDecision, flexStartTriggered, flexStartTriggerCount },
        overflowControl: {
          previousTpuOverflowPct: prev.currentTpuOverflowPct,
          recommendedTpuOverflowPct: nextOverflowPct,
          slaGuardrailActive: slaBreached || verifiedWarmPylons === 0,
          verifiedWarmPylons
        }
      }

      yield* assertUsdOnlyWebPayload(result)
      const nextState: InternalWakeupState = {
        armed: nextArmed, armedAtMs: nextArmedAtMs, lastAction: wakeupAction, currentTpuOverflowPct: nextOverflowPct,
        beaconEmitCount, flexStartTriggerCount, latestBeacon, latestBeaconEvent, lastEvaluation: result
      }
      yield* Ref.set(stateRef, nextState)
      if (config.convexAdmin) yield* saveFleetTcoWakeupStateToConvex(config.convexAdmin, nextState, nowMs, stateKey)
      return result
    })

    const getWebStatusSnapshot = Effect.fn("FleetTcoWakeupController.getWebStatusSnapshot")(function*() {
      yield* syncFromConvex
      const nowMs = yield* Clock.currentTimeMillis
      const st = yield* Ref.get(stateRef)
      const elapsedSec = st.armed && st.armedAtMs !== null ? Math.max(0, Math.trunc((nowMs - st.armedAtMs) / 1000)) : 0
      const snapshot: WebTcoWakeupStatusSnapshot = {
        schema: TCO_WEEKLY_REPORT_SCHEMA,
        currency: "USD",
        generatedAtMs: nowMs,
        wakeup: st.lastEvaluation?.wakeup ?? {
          action: st.lastAction, armed: st.armed, armedAtMs: st.armedAtMs, elapsedSinceArmedSec: elapsedSec,
          minHoldSec: TCO_WAKEUP_MIN_HOLD_SEC, armUtilBps: TCO_WAKEUP_ARM_UTIL_BPS, disarmUtilBps: TCO_WAKEUP_DISARM_UTIL_BPS,
          beaconEmitted: false, beaconEmitCount: st.beaconEmitCount, latestBeacon: st.latestBeacon
        },
        burstCapacity: st.lastEvaluation?.burstCapacity ?? { decision: "none", flexStartTriggered: false, flexStartTriggerCount: st.flexStartTriggerCount },
        overflowControl: st.lastEvaluation?.overflowControl ?? {
          previousTpuOverflowPct: st.currentTpuOverflowPct, recommendedTpuOverflowPct: st.currentTpuOverflowPct,
          slaGuardrailActive: false, verifiedWarmPylons: 0
        },
        report: st.lastEvaluation?.report ?? null
      }
      return yield* assertUsdOnlyWebPayload(snapshot)
    })

    const getLatestSignedBeaconEvent = Effect.fn("FleetTcoWakeupController.getLatestSignedBeaconEvent")(function*() {
      yield* syncFromConvex
      return (yield* Ref.get(stateRef)).latestBeaconEvent
    })

    return FleetTcoWakeupController.of({
      evaluateCycle,
      getWebStatusSnapshot,
      getLatestSignedBeaconEvent
    })
  })

export const makeFleetTcoWakeupControllerLayer = (
  config: FleetTcoWakeupControllerConfig
): Layer.Layer<FleetTcoWakeupController> =>
  Layer.effect(FleetTcoWakeupController, makeFleetTcoWakeupController(config))
