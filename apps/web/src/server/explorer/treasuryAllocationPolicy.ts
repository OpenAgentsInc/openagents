/**
 * Deterministic 25% Gross-Margin Bitcoin Treasury Allocation Policy (`#15123` `M1d`).
 *
 * Connects recurring subscription (`Plus $20`, `Super $100`, `Ultra $200`) and hosted
 * cloud usage gross margin (`max(0, realizedCloudRevenueMicros - upstreamCogsMicros)`)
 * to OpenAgents' 4 public `L0_public_full` contributor pools on `/explorer`:
 *   1. `pool:openagents_dave_traces` (default `3,000 bps` — Lane 1 scrubbed `ATIF-v2.0` traces)
 *   2. `pool:openagents_zealot_training` (default `4,000 bps` — Lane 2 `W4`/`W5`/validators/`BEP-52`)
 *   3. `pool:openagents_bug_bounties` (default `1,500 bps` — Lane 4 `/earn bug` fault slices)
 *   4. `pool:openagents_optimization` (default `1,500 bps` — Lane 5 `/earn optimize` `/rsi` wins)
 *
 * Direct `70/20/10` plugin calls (`capability_x402_split`) and Pylon N-leg splits
 * (`pylon_swarm_nleg_settlement`) settle directly per call and are strictly excluded.
 * All splits use integer / `BigInt` Hamilton largest-remainder rounding (`0` dust loss)
 * with RFC-4122 UUIDv5 idempotency.
 */
import crypto from "node:crypto"
import {
  computeSettlementAnchorKey,
  type ExplorerLegRole,
  type ExplorerTxKind,
  type RawExplorerTransactionInput,
  type RawExplorerTransactionLegInput
} from "@openagentsinc/shared/explorer.ts"
import * as Schema from "effect/Schema"

export const TREASURY_BPS_DENOMINATOR = 10_000 as const
export const DEFAULT_TREASURY_MARGIN_BPS = 2_500 as const

export const TREASURY_SOURCE_POOL_KEY = "pool:openagents_cloud_gross_margin" as const

export const TREASURY_POOL_DAVE_TRACES = "pool:openagents_dave_traces" as const
export const TREASURY_POOL_ZEALOT_TRAINING = "pool:openagents_zealot_training" as const
export const TREASURY_POOL_BUG_BOUNTIES = "pool:openagents_bug_bounties" as const
export const TREASURY_POOL_OPTIMIZATION = "pool:openagents_optimization" as const

export const CANONICAL_TREASURY_POOL_KEYS = [
  TREASURY_POOL_DAVE_TRACES,
  TREASURY_POOL_ZEALOT_TRAINING,
  TREASURY_POOL_BUG_BOUNTIES,
  TREASURY_POOL_OPTIMIZATION
] as const

export type CanonicalTreasuryPoolKey = (typeof CANONICAL_TREASURY_POOL_KEYS)[number]

/**
 * Canonical OpenAgents Treasury UUIDv5 namespace (`d41f85a2-7b2e-5123-9e4a-0a1512300001`).
 */
const TREASURY_UUID_V5_NAMESPACE_HEX = "d41f85a27b2e51239e4a0a1512300001"
const RFC4122_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export class TreasuryAllocationPolicyError extends Schema.TaggedError<TreasuryAllocationPolicyError>()(
  "TreasuryAllocationPolicyError",
  {
    code: Schema.Literals([
      "invalid_margin_bps",
      "invalid_pool_shares",
      "invalid_anchor_seed",
      "invalid_spark_transfer"
    ]),
    message: Schema.String
  }
) {}

export interface TreasuryPoolShareSpec {
  readonly poolKey: CanonicalTreasuryPoolKey
  readonly shareBps: number
  readonly laneLabel: string
  readonly legRole: ExplorerLegRole
  readonly workKind: string
}

export const DEFAULT_TREASURY_POOL_SHARES: ReadonlyArray<TreasuryPoolShareSpec> = [
  {
    poolKey: TREASURY_POOL_DAVE_TRACES,
    shareBps: 3_000,
    laneLabel: "Lane 1 ATIF-v2.0 traces (Dave)",
    legRole: "trace_buyer",
    workKind: "treasury_lane1_traces"
  },
  {
    poolKey: TREASURY_POOL_ZEALOT_TRAINING,
    shareBps: 4_000,
    laneLabel: "Lane 2 Zealot W4/W5 & validators",
    legRole: "trunk_diloco_pool",
    workKind: "treasury_lane2_zealot"
  },
  {
    poolKey: TREASURY_POOL_BUG_BOUNTIES,
    shareBps: 1_500,
    laneLabel: "Lane 4 deterministic bug slices",
    legRole: "bounty_poster",
    workKind: "treasury_lane4_bugs"
  },
  {
    poolKey: TREASURY_POOL_OPTIMIZATION,
    shareBps: 1_500,
    laneLabel: "Lane 5 kernel & harness optimization",
    legRole: "bounty_poster",
    workKind: "treasury_lane5_optimization"
  }
] as const

export interface TreasuryAllocationPolicyConfig {
  /** Basis points of realized cloud gross margin earmarked to contributor pools (default `2500` = `25%`). */
  readonly treasuryMarginBps?: number | undefined
  /** Per-pool basis-point weights summing to `10_000`. */
  readonly poolSharesBps?:
    | Readonly<Partial<Record<CanonicalTreasuryPoolKey, number>>>
    | undefined
}

export interface ValidatedTreasuryAllocationPolicy {
  readonly treasuryMarginBps: number
  readonly pools: ReadonlyArray<TreasuryPoolShareSpec>
}

export const resolveTreasuryAllocationPolicy = (
  config?: TreasuryAllocationPolicyConfig | undefined
): ValidatedTreasuryAllocationPolicy => {
  const marginBps =
    config?.treasuryMarginBps !== undefined ? Math.trunc(config.treasuryMarginBps) : DEFAULT_TREASURY_MARGIN_BPS
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps > TREASURY_BPS_DENOMINATOR) {
    throw new TreasuryAllocationPolicyError({
      code: "invalid_margin_bps",
      message: `treasuryMarginBps must be an integer in [0, 10000], got ${String(config?.treasuryMarginBps)}`
    })
  }

  const overrides = config?.poolSharesBps
  const pools: Array<TreasuryPoolShareSpec> = DEFAULT_TREASURY_POOL_SHARES.map((spec) => {
    const raw = overrides?.[spec.poolKey]
    const shareBps = raw !== undefined ? Math.trunc(raw) : spec.shareBps
    return {
      ...spec,
      shareBps
    }
  })

  let sumBps = 0
  for (const p of pools) {
    if (!Number.isInteger(p.shareBps) || p.shareBps < 0 || p.shareBps > TREASURY_BPS_DENOMINATOR) {
      throw new TreasuryAllocationPolicyError({
        code: "invalid_pool_shares",
        message: `Pool ${p.poolKey} shareBps must be an integer in [0, 10000], got ${p.shareBps}`
      })
    }
    sumBps += p.shareBps
  }
  if (sumBps !== TREASURY_BPS_DENOMINATOR) {
    throw new TreasuryAllocationPolicyError({
      code: "invalid_pool_shares",
      message: `Treasury pool shares must sum to 10000 bps, got ${sumBps}`
    })
  }

  return {
    treasuryMarginBps: marginBps,
    pools
  }
}

/**
 * RFC-4122 §4.3 SHA-1 UUIDv5 generator over the OpenAgents Treasury namespace.
 */
export const deriveTreasuryAllocationUuidV5 = (seed: string): string => {
  const clean = seed.trim()
  if (clean.length === 0) {
    throw new TreasuryAllocationPolicyError({
      code: "invalid_anchor_seed",
      message: "Treasury allocation idempotency seed must be non-empty."
    })
  }
  if (RFC4122_UUID_RE.test(clean)) {
    return clean.toLowerCase()
  }
  const nsBytes = Buffer.from(TREASURY_UUID_V5_NAMESPACE_HEX, "hex")
  const digest = crypto
    .createHash("sha1")
    .update(nsBytes)
    .update(Buffer.from(clean, "utf8"))
    .digest()
  const bytes = Uint8Array.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Buffer.from(bytes).toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const hasVerifiedTreasuryBitcoinProof = (raw: string | null | undefined): boolean => {
  const clean = (raw ?? "").trim()
  if (clean.length < 8) return false
  if (/^(?:unsettled|pending|none|mock_unverified|placeholder|0+)/i.test(clean)) return false
  return (
    /^spark_[a-zA-Z0-9_-]{8,}$/.test(clean) ||
    /^ln[a-z0-9_:-]{8,}$/i.test(clean) ||
    (/^[0-9a-f]{64}$/i.test(clean) && !/^0+$/.test(clean))
  )
}

/**
 * Excludes direct `70/20/10` plugin calls (`capability_x402_split`) and Pylon N-leg
 * swarm calls (`pylon_swarm_nleg_settlement`), which clear directly per invocation.
 */
export const isEligibleForGrossMarginTreasury = (input: {
  readonly revenueKind?:
    | "subscription_invoice"
    | "cloud_inference"
    | "cloud_tool"
    | "periodic_margin_close"
    | "plugin_x402_direct"
    | "pylon_swarm_nleg"
    | string
    | undefined
  readonly reason?: string | undefined
  readonly txKind?: ExplorerTxKind | string | undefined
  readonly directPluginSplit?: boolean | undefined
  readonly pylonSwarmSplit?: boolean | undefined
}): boolean => {
  if (input.directPluginSplit === true || input.pylonSwarmSplit === true) {
    return false
  }
  const revKind = (input.revenueKind ?? "").trim().toLowerCase()
  if (
    revKind === "plugin_x402_direct" ||
    revKind === "pylon_swarm_nleg" ||
    revKind.includes("x402") ||
    revKind.includes("70/20/10") ||
    revKind.includes("pylon_swarm")
  ) {
    return false
  }
  const cleanReason = (input.reason ?? "").trim().toLowerCase()
  if (
    cleanReason.startsWith("plugin_cap_hold:") ||
    cleanReason.startsWith("plugin_x402:") ||
    cleanReason.startsWith("swarm_") ||
    cleanReason.startsWith("pylon_swarm") ||
    cleanReason.includes("x402") ||
    cleanReason.includes("70/20/10")
  ) {
    return false
  }
  const txk = (input.txKind ?? "").trim().toLowerCase()
  if (txk === "capability_x402_split" || txk === "pylon_swarm_nleg_settlement") {
    return false
  }
  return true
}

/**
 * Deterministic `BigInt` Hamilton largest-remainder allocator (`0` dust loss).
 * Ties break strictly by canonical input index (`0 .. weightsBps.length - 1`).
 */
export const allocateHamiltonBigInt = (
  totalUnits: bigint,
  weightsBps: ReadonlyArray<number>
): ReadonlyArray<bigint> => {
  if (totalUnits <= 0n || weightsBps.length === 0) {
    return weightsBps.map(() => 0n)
  }
  let weightSum = 0n
  for (const w of weightsBps) {
    weightSum += BigInt(Math.max(0, Math.trunc(w)))
  }
  if (weightSum <= 0n) {
    return weightsBps.map(() => 0n)
  }

  const floors: Array<bigint> = []
  const remainders: Array<{ readonly idx: number; readonly rem: bigint }> = []
  let floorSum = 0n

  for (let idx = 0; idx < weightsBps.length; idx += 1) {
    const w = BigInt(Math.max(0, Math.trunc(weightsBps[idx]!)))
    const numer = totalUnits * w
    const fl = numer / weightSum
    const rem = numer % weightSum
    floors.push(fl)
    floorSum += fl
    remainders.push({ idx, rem })
  }

  let leftover = totalUnits - floorSum
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1
    return a.idx - b.idx
  })

  let cursor = 0
  while (leftover > 0n && cursor < remainders.length) {
    const targetIdx = remainders[cursor]!.idx
    floors[targetIdx] = floors[targetIdx]! + 1n
    leftover -= 1n
    cursor += 1
  }

  return floors
}

export interface TreasuryPoolAllocationLeg {
  readonly poolKey: CanonicalTreasuryPoolKey
  readonly laneLabel: string
  readonly legRole: ExplorerLegRole
  readonly workKind: string
  readonly shareBps: number
  readonly allocatedUsdMicros: number
  readonly allocatedSats: number
  readonly allocatedMsat: number
}

export interface GrossMarginTreasuryAllocationPlan {
  readonly eligible: boolean
  readonly allocationUuid: string
  readonly settlementAnchorKey: string
  readonly realizedCloudRevenueMicros: number
  readonly upstreamCogsMicros: number
  readonly grossMarginMicros: number
  readonly treasuryMarginBps: number
  readonly earmarkUsdMicros: number
  readonly earmarkSats: number
  readonly earmarkMsat: number
  readonly realBitcoinMoved: boolean
  readonly legs: ReadonlyArray<TreasuryPoolAllocationLeg>
}

export interface ComputeGrossMarginTreasuryInput {
  readonly anchorSeed: string
  readonly realizedCloudRevenueMicros: number
  readonly upstreamCogsMicros: number
  readonly revenueKind?: string | undefined
  readonly reason?: string | undefined
  readonly txKind?: ExplorerTxKind | string | undefined
  readonly directPluginSplit?: boolean | undefined
  readonly pylonSwarmSplit?: boolean | undefined
  /** Optional verified Spark L2 transfer ID + settled sats when sweeping real BTC into pools. */
  readonly sparkTransferId?: string | undefined
  readonly settledSats?: number | undefined
  readonly policy?: TreasuryAllocationPolicyConfig | undefined
}

export const computeGrossMarginTreasuryAllocation = (
  input: ComputeGrossMarginTreasuryInput
): GrossMarginTreasuryAllocationPlan => {
  const validated = resolveTreasuryAllocationPolicy(input.policy)
  const allocationUuid = deriveTreasuryAllocationUuidV5(input.anchorSeed)
  const revenue =
    Number.isFinite(input.realizedCloudRevenueMicros) && input.realizedCloudRevenueMicros > 0
      ? Math.trunc(input.realizedCloudRevenueMicros)
      : 0
  const cogs =
    Number.isFinite(input.upstreamCogsMicros) && input.upstreamCogsMicros > 0
      ? Math.trunc(input.upstreamCogsMicros)
      : 0

  const eligible = isEligibleForGrossMarginTreasury({
    revenueKind: input.revenueKind,
    reason: input.reason,
    txKind: input.txKind,
    directPluginSplit: input.directPluginSplit,
    pylonSwarmSplit: input.pylonSwarmSplit
  })

  const grossMarginMicros = eligible ? Math.max(0, revenue - cogs) : 0
  const earmarkBig =
    (BigInt(grossMarginMicros) * BigInt(validated.treasuryMarginBps)) /
    BigInt(TREASURY_BPS_DENOMINATOR)
  const earmarkUsdMicros = Number(earmarkBig)

  const cleanSparkId = (input.sparkTransferId ?? "").trim()
  const rawSats =
    typeof input.settledSats === "number" && Number.isFinite(input.settledSats) && input.settledSats > 0
      ? Math.trunc(input.settledSats)
      : 0
  const hasSparkSettlement = eligible && hasVerifiedTreasuryBitcoinProof(cleanSparkId) && rawSats > 0
  const earmarkSats = hasSparkSettlement ? rawSats : 0
  const earmarkMsat = earmarkSats * 1_000

  const weights = validated.pools.map((p) => p.shareBps)
  const usdSplits = allocateHamiltonBigInt(BigInt(earmarkUsdMicros), weights)
  const satSplits = allocateHamiltonBigInt(BigInt(earmarkSats), weights)

  const settlementAnchorKey = hasSparkSettlement
    ? computeSettlementAnchorKey({
        kind: "spark",
        transferId: deriveTreasuryAllocationUuidV5(cleanSparkId)
      })
    : computeSettlementAnchorKey({
        kind: "oa_credit",
        entryId: `treasury_v5_${allocationUuid}`
      })

  const legs: Array<TreasuryPoolAllocationLeg> = validated.pools.map((pool, idx) => {
    const sats = Number(satSplits[idx]!)
    return {
      poolKey: pool.poolKey,
      laneLabel: pool.laneLabel,
      legRole: pool.legRole,
      workKind: pool.workKind,
      shareBps: pool.shareBps,
      allocatedUsdMicros: Number(usdSplits[idx]!),
      allocatedSats: sats,
      allocatedMsat: sats * 1_000
    }
  })

  return {
    eligible,
    allocationUuid,
    settlementAnchorKey,
    realizedCloudRevenueMicros: revenue,
    upstreamCogsMicros: cogs,
    grossMarginMicros,
    treasuryMarginBps: validated.treasuryMarginBps,
    earmarkUsdMicros,
    earmarkSats,
    earmarkMsat,
    realBitcoinMoved: hasSparkSettlement,
    legs
  }
}

export interface BuildTreasuryExplorerTxInput extends ComputeGrossMarginTreasuryInput {
  readonly nowMs: number
  readonly parentTxId?: string | null | undefined
  readonly periodLabel?: string | undefined
  /**
   * Buyer privacy level from `resolveAccountExplorerDisclosure`:
   * OpenAgents pools ALWAYS remain `L0_public_full`, while `L3_aggregate_only`
   * strips any buyer/invoice reference from public artifact labels.
   */
  readonly buyerDisclosureLevel?:
    | "L0_public_full"
    | "L1_public_pseudonymous"
    | "L2_public_redacted"
    | "L3_aggregate_only"
    | undefined
  readonly sourceProofRef?: string | undefined
}

export const buildTreasuryAllocationExplorerTx = (
  input: BuildTreasuryExplorerTxInput
): {
  readonly plan: GrossMarginTreasuryAllocationPlan
  readonly rawTx: RawExplorerTransactionInput | null
} => {
  const plan = computeGrossMarginTreasuryAllocation(input)
  if (!plan.eligible || (plan.earmarkUsdMicros <= 0 && plan.earmarkMsat <= 0)) {
    return { plan, rawTx: null }
  }

  const isL3Buyer = input.buyerDisclosureLevel === "L3_aggregate_only"
  const artifactKey = isL3Buyer
    ? `treasury:confidential_epoch:${Math.floor(input.nowMs / 3_600_000)}`
    : `treasury:${plan.allocationUuid}`
  const artifactLabel = isL3Buyer
    ? "Confidential gross-margin treasury allocation"
    : (input.periodLabel?.trim() || `Gross-margin earmark (${plan.treasuryMarginBps / 100}%)`)

  const useSparkRail = plan.realBitcoinMoved && plan.earmarkMsat > 0
  const activeLegs = plan.legs.filter((l) =>
    useSparkRail ? l.allocatedMsat > 0 : l.allocatedUsdMicros > 0
  )
  if (activeLegs.length === 0) {
    return { plan, rawTx: null }
  }

  const explorerLegs: Array<RawExplorerTransactionLegInput> = [
    {
      direction: "debit",
      actorKey: TREASURY_SOURCE_POOL_KEY,
      counterpartyActorKey: activeLegs[0]!.poolKey,
      legDisclosureLevel: "L0_public_full",
      role: "payer",
      shareBps: TREASURY_BPS_DENOMINATOR,
      amountMsat: useSparkRail ? plan.earmarkMsat : 0,
      amountSats: useSparkRail ? plan.earmarkSats : 0,
      amountUsdMicros: useSparkRail ? 0 : plan.earmarkUsdMicros,
      status: "settled",
      workKind: "treasury_gross_margin_allocation",
      artifactKey,
      memo: `25% gross-margin contributor earmark`
    },
    ...activeLegs.map(
      (leg): RawExplorerTransactionLegInput => ({
        direction: "credit",
        actorKey: leg.poolKey,
        counterpartyActorKey: TREASURY_SOURCE_POOL_KEY,
        legDisclosureLevel: "L0_public_full",
        role: leg.legRole,
        shareBps: leg.shareBps,
        amountMsat: useSparkRail ? leg.allocatedMsat : 0,
        amountSats: useSparkRail ? leg.allocatedSats : 0,
        amountUsdMicros: useSparkRail ? 0 : leg.allocatedUsdMicros,
        status: "settled",
        workKind: leg.workKind,
        artifactKey,
        memo: leg.laneLabel
      })
    )
  ]

  const cleanSparkRef = (input.sparkTransferId ?? "").trim()
  const sparkUuid = useSparkRail ? deriveTreasuryAllocationUuidV5(cleanSparkRef) : ""

  const rawTx: RawExplorerTransactionInput = {
    settlementAnchorKey: plan.settlementAnchorKey,
    parentTxId: isL3Buyer ? null : (input.parentTxId ?? null),
    txKind: useSparkRail ? "p2p_spark_transfer" : "cloud_credit_grant_or_topup",
    status: "settled",
    rail: useSparkRail ? "spark_l2" : "oa_usd_credits",
    primaryUnit: useSparkRail ? "sats" : "usd_micros",
    realBitcoinMoved: useSparkRail,
    verificationTier: useSparkRail
      ? "tier_3_rail_or_share2_verified"
      : "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: input.nowMs,
    settledAtMs: input.nowMs,
    summary: useSparkRail
      ? `Bitcoin treasury funded 4 L0 contributor pools (${plan.earmarkSats} sats)`
      : `Gross-margin treasury earmarked 4 L0 contributor pools (${(plan.treasuryMarginBps / 100).toFixed(0)}%)`,
    conservation: {
      grossInMsat: useSparkRail ? plan.earmarkMsat : 0,
      settledPayeesMsat: useSparkRail ? plan.earmarkMsat : 0,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: useSparkRail ? 0 : plan.earmarkUsdMicros,
      settledPayeesUsdMicros: useSparkRail ? 0 : plan.earmarkUsdMicros,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "treasury_gross_margin_allocation",
      primaryArtifactKey: artifactKey,
      artifactLabel,
      metrics: {
        treasuryMarginBps: plan.treasuryMarginBps,
        grossMarginUsdMicros: plan.grossMarginMicros,
        earmarkUsdMicros: plan.earmarkUsdMicros,
        poolCount: activeLegs.length
      }
    },
    legs: explorerLegs,
    proofs: useSparkRail
      ? [
          {
            kind: "spark_transfer",
            ref: `spark:${sparkUuid}`,
            verifiedAtMs: input.nowMs
          },
          {
            kind: "conservation_commitment",
            ref: `uuidv5:${plan.allocationUuid}`,
            verifiedAtMs: input.nowMs
          }
        ]
      : [
          {
            kind: "conservation_commitment",
            ref: `uuidv5:${plan.allocationUuid}`,
            verifiedAtMs: input.nowMs
          },
          ...(input.sourceProofRef && !isL3Buyer
            ? [
                {
                  kind: "oa_credit_ledger_entry" as const,
                  ref: input.sourceProofRef,
                  verifiedAtMs: input.nowMs
                }
              ]
            : [])
        ]
  }

  return { plan, rawTx }
}
