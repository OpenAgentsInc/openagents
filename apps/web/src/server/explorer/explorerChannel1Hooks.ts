/**
 * Channel-1 Gateway Same-Process / Same-Mutation Explorer Hooks (`#15019` `EX-02`).
 *
 * Bridges:
 *   1. `CreditLedgerService` (`grant` & `debit` — honoring `zdrPreferred` / `encryptionTier`
 *      -> `L3_aggregate_only`, standard unlinked web accounts -> `L1_public_pseudonymous` `acct_<12hex>`).
 *   2. `InferenceRoutes` (`earn-concierge` sponsored Helium turns).
 *   3. `PluginClearingService` (`settleX402`, `refundX402`, `sweepRoyalties`).
 *   4. `DataBrokerService` (`sell` HTTP trace purchases).
 *   5. `swarmDualLedgerSettlement` (`pylon_swarm_nleg_settlement` 5-role split + `strike` withholding).
 */
import crypto from "node:crypto"
import {
  computeSettlementAnchorKey,
  mapTraceAttributionToDisclosure,
  type ExplorerDisclosureLevel,
  type RawExplorerTransactionInput,
  type RawExplorerTransactionLegInput
} from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import * as Effect from "effect/Effect"
import type { AccountBillingProfileRecord } from "../lib/creditLedgerTypes.ts"
import type { SwarmTurnSettlementInput, SwarmTurnSettlementResult } from "../lib/swarmDualLedgerSettlement.ts"
import type { ExplorerLedgerServiceApi, RecordExplorerTxResult } from "./ExplorerLedgerService.ts"
import {
  buildTreasuryAllocationExplorerTx,
  CANONICAL_TREASURY_POOL_KEYS,
  computeGrossMarginTreasuryAllocation,
  DEFAULT_TREASURY_MARGIN_BPS,
  deriveTreasuryAllocationUuidV5,
  hasVerifiedTreasuryBitcoinProof,
  isEligibleForGrossMarginTreasury,
  resolveTreasuryAllocationPolicy,
  TREASURY_POOL_BUG_BOUNTIES,
  TREASURY_POOL_DAVE_TRACES,
  TREASURY_POOL_OPTIMIZATION,
  TREASURY_POOL_ZEALOT_TRAINING,
  TREASURY_SOURCE_POOL_KEY,
  TreasuryAllocationPolicyError,
  type BuildTreasuryExplorerTxInput,
  type CanonicalTreasuryPoolKey,
  type ComputeGrossMarginTreasuryInput,
  type GrossMarginTreasuryAllocationPlan,
  type TreasuryAllocationPolicyConfig
} from "./treasuryAllocationPolicy.ts"

export {
  buildTreasuryAllocationExplorerTx,
  CANONICAL_TREASURY_POOL_KEYS,
  computeGrossMarginTreasuryAllocation,
  DEFAULT_TREASURY_MARGIN_BPS,
  deriveTreasuryAllocationUuidV5,
  hasVerifiedTreasuryBitcoinProof,
  isEligibleForGrossMarginTreasury,
  resolveTreasuryAllocationPolicy,
  TREASURY_POOL_BUG_BOUNTIES,
  TREASURY_POOL_DAVE_TRACES,
  TREASURY_POOL_OPTIMIZATION,
  TREASURY_POOL_ZEALOT_TRAINING,
  TREASURY_SOURCE_POOL_KEY,
  TreasuryAllocationPolicyError,
  type BuildTreasuryExplorerTxInput,
  type CanonicalTreasuryPoolKey,
  type ComputeGrossMarginTreasuryInput,
  type GrossMarginTreasuryAllocationPlan,
  type TreasuryAllocationPolicyConfig
}

export {
  buildEarnSatsExplorerTx,
  deriveEarnSettlementUuidV5,
  EARN_LANE_TREASURY_POOLS,
  enforceSovereignTransparencyFloor,
  hasVerifiedBitcoinRailProof,
  recordEarnSatsSettlementInExplorer,
  resolveContributorActorKey,
  type RecordEarnSatsSettlementInput
} from "./explorerEarnLaneHooks.ts"

const ACCOUNT_HMAC_SALT = "openagents.explorer.account-hmac.v1"

/**
 * Deterministic pseudonymous `acct_<12hex>` identifier for keyless Cloud accounts (`INV-EXP-04`).
 * Guarantees `0` email (`@`), WorkOS (`wos_`), or Stripe (`cus_`, `pi_`) leakage.
 */
export const pseudonymizeExplorerAccountKey = (rawAccountId: string): string => {
  const clean = rawAccountId.trim()
  if (clean.startsWith("npub:npub1")) return clean
  const hex = crypto
    .createHmac("sha256", ACCOUNT_HMAC_SALT)
    .update(clean, "utf8")
    .digest("hex")
    .slice(0, 12)
  return `acct_${hex}`
}

export const resolveAccountExplorerDisclosure = (
  profile: AccountBillingProfileRecord | null | undefined,
  linkedNpubOptIn?: string | null | undefined
): ExplorerDisclosureLevel => {
  if (
    profile?.zdrPreferred === true ||
    profile?.encryptionTier === "e2ee_pq" ||
    profile?.encryptionTier === "pro_cloud_cmek" ||
    profile?.encryptionTier === "pro_tee"
  ) {
    return "L3_aggregate_only"
  }
  if (linkedNpubOptIn && linkedNpubOptIn.startsWith("npub1")) {
    return "L0_public_full"
  }
  return "L1_public_pseudonymous"
}

export const recordCreditGrantInExplorer = (
  explorer: ExplorerLedgerServiceApi | undefined,
  input: {
    readonly entryId: string
    readonly accountId: string
    readonly amountMicros: number
    readonly grantType: string
    readonly reason: string
    readonly nowMs: number
    readonly profile?: AccountBillingProfileRecord | null | undefined
  }
): Effect.Effect<void> => {
  if (!explorer || input.amountMicros <= 0) return Effect.void
  const disc = resolveAccountExplorerDisclosure(input.profile)
  const acctActor = pseudonymizeExplorerAccountKey(input.accountId)
  const isStripe = input.grantType.includes("stripe") || input.reason.toLowerCase().includes("stripe")
  const isPromo =
    input.grantType.includes("starter") ||
    input.grantType.includes("promo") ||
    input.grantType.includes("helium")
  const rail = isStripe
    ? ("stripe_usd_topup" as const)
    : isPromo
      ? ("oa_promo_credits" as const)
      : ("oa_usd_credits" as const)
  const payerPool =
    disc === "L3_aggregate_only"
      ? "acct_cloud_treasury"
      : isStripe
        ? "pool:openagents_stripe_checkout"
        : "pool:openagents_growth_pool"

  const raw: RawExplorerTransactionInput = {
    settlementAnchorKey: computeSettlementAnchorKey({ kind: "oa_credit", entryId: input.entryId }),
    parentTxId: null,
    txKind: "cloud_credit_grant_or_topup",
    status: "settled",
    rail,
    primaryUnit: "usd_micros",
    realBitcoinMoved: false,
    verificationTier: "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: disc,
    createdAtMs: input.nowMs,
    settledAtMs: input.nowMs,
    summary: `Cloud USD credit grant (${input.grantType})`,
    conservation: {
      grossInMsat: 0,
      settledPayeesMsat: 0,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: input.amountMicros,
      settledPayeesUsdMicros: input.amountMicros,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "cloud_credit_grant",
      primaryArtifactKey: `grant:${input.grantType}`,
      artifactLabel: input.grantType
    },
    legs: [
      {
        direction: "debit",
        actorKey: payerPool,
        counterpartyActorKey: acctActor,
        legDisclosureLevel: disc === "L3_aggregate_only" ? "L3_aggregate_only" : "L0_public_full",
        role: "payer",
        shareBps: 10000,
        amountMsat: 0,
        amountSats: 0,
        amountUsdMicros: input.amountMicros,
        status: "settled",
        workKind: "cloud_credit_grant",
        artifactKey: `grant:${input.grantType}`
      },
      {
        direction: "credit",
        actorKey: acctActor,
        counterpartyActorKey: payerPool,
        legDisclosureLevel: disc,
        role: input.grantType.includes("referral") ? "referral_kickback" : "credit_recipient",
        shareBps: 10000,
        amountMsat: 0,
        amountSats: 0,
        amountUsdMicros: input.amountMicros,
        status: "settled",
        workKind: "cloud_credit_grant",
        artifactKey: `grant:${input.grantType}`
      }
    ],
    proofs: [
      {
        kind: "oa_credit_ledger_entry",
        ref: input.entryId,
        verifiedAtMs: input.nowMs
      }
    ]
  }

  return explorer
    .recordTransaction(raw, {
      ingestionSource: "channel1_credit_ledger",
      ownerAccountId: input.accountId,
      isGatewayAcid: true,
      nowMs: input.nowMs
    })
    .pipe(
      Effect.asVoid,
      Effect.orElseSucceed(() => undefined)
    )
}

export interface RecordTreasuryAllocationInExplorerInput extends ComputeGrossMarginTreasuryInput {
  readonly nowMs: number
  readonly buyerAccountId?: string | null | undefined
  readonly buyerProfile?: AccountBillingProfileRecord | null | undefined
  readonly buyerLinkedNpubOptIn?: string | null | undefined
  readonly parentTxId?: string | null | undefined
  readonly periodLabel?: string | undefined
  readonly sourceProofRef?: string | undefined
}

export interface RecordTreasuryAllocationInExplorerResult {
  readonly recorded: boolean
  readonly created: boolean
  readonly txId: string | null
  readonly plan: GrossMarginTreasuryAllocationPlan
}

export const recordGrossMarginTreasuryAllocationInExplorer = (
  explorer: ExplorerLedgerServiceApi | undefined,
  input: RecordTreasuryAllocationInExplorerInput
): Effect.Effect<RecordTreasuryAllocationInExplorerResult> =>
  Effect.gen(function* () {
    const buyerDisc = input.buyerAccountId
      ? resolveAccountExplorerDisclosure(input.buyerProfile, input.buyerLinkedNpubOptIn)
      : "L0_public_full"
    const built = buildTreasuryAllocationExplorerTx({
      ...input,
      buyerDisclosureLevel: buyerDisc
    })
    if (!explorer || !built.rawTx) {
      return {
        recorded: false,
        created: false,
        txId: null,
        plan: built.plan
      }
    }
    const res: RecordExplorerTxResult | null = yield* explorer
      .recordTransaction(built.rawTx, {
        ingestionSource: "channel1_treasury_policy",
        hasRailOrShare2Proof: built.plan.realBitcoinMoved,
        isGatewayAcid: true,
        nowMs: input.nowMs
      })
      .pipe(Effect.orElseSucceed(() => null))
    if (!res) {
      return {
        recorded: false,
        created: false,
        txId: null,
        plan: built.plan
      }
    }
    return {
      recorded: true,
      created: res.created,
      txId: res.tx.txId,
      plan: built.plan
    }
  })

export const recordCreditDebitInExplorer = (
  explorer: ExplorerLedgerServiceApi | undefined,
  input: {
    readonly entryId: string
    readonly accountId: string
    readonly amountMicros: number
    readonly paygDebitedMicros?: number | undefined
    readonly model: string | null
    readonly reason: string
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens: number
    readonly nowMs: number
    readonly profile?: AccountBillingProfileRecord | null | undefined
    readonly upstreamCogsMicros?: number | undefined
    readonly revenueKind?: string | undefined
    readonly directPluginSplit?: boolean | undefined
    readonly pylonSwarmSplit?: boolean | undefined
    readonly treasuryPolicy?: TreasuryAllocationPolicyConfig | undefined
  }
): Effect.Effect<void> => {
  if (!explorer || input.amountMicros <= 0) return Effect.void
  const disc = resolveAccountExplorerDisclosure(input.profile)
  const acctActor = pseudonymizeExplorerAccountKey(input.accountId)
  const gatewayActor =
    disc === "L3_aggregate_only" ? "acct_confidential_gateway" : "pool:openagents_inference_gateway"
  const modelSlug = input.model ?? "openagents/pq4a"

  const raw: RawExplorerTransactionInput = {
    settlementAnchorKey: computeSettlementAnchorKey({ kind: "oa_credit", entryId: input.entryId }),
    parentTxId: null,
    txKind: "cloud_inference_or_sponsored_turn",
    status: "settled",
    rail: "oa_usd_credits",
    primaryUnit: "usd_micros",
    realBitcoinMoved: false,
    verificationTier: "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: disc,
    createdAtMs: input.nowMs,
    settledAtMs: input.nowMs,
    summary: `Hosted inference turn on ${modelSlug}`,
    conservation: {
      grossInMsat: 0,
      settledPayeesMsat: 0,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: input.amountMicros,
      settledPayeesUsdMicros: input.amountMicros,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "cloud_inference",
      primaryArtifactKey: `model:${modelSlug}`,
      artifactLabel: modelSlug,
      metrics: {
        promptTokens: input.inputTokens,
        completionTokens: input.outputTokens,
        cacheReadInputTokens: input.cachedTokens
      }
    },
    legs: [
      {
        direction: "debit",
        actorKey: acctActor,
        counterpartyActorKey: gatewayActor,
        legDisclosureLevel: disc,
        role: "payer",
        shareBps: 10000,
        amountMsat: 0,
        amountSats: 0,
        amountUsdMicros: input.amountMicros,
        status: "settled",
        workKind: "cloud_inference",
        artifactKey: `model:${modelSlug}`
      },
      {
        direction: "credit",
        actorKey: gatewayActor,
        counterpartyActorKey: acctActor,
        legDisclosureLevel: disc === "L3_aggregate_only" ? "L3_aggregate_only" : "L0_public_full",
        role: "inference_gateway",
        shareBps: 10000,
        amountMsat: 0,
        amountSats: 0,
        amountUsdMicros: input.amountMicros,
        status: "settled",
        workKind: "cloud_inference",
        artifactKey: `model:${modelSlug}`
      }
    ],
    proofs: [
      {
        kind: "oa_credit_ledger_entry",
        ref: input.entryId,
        verifiedAtMs: input.nowMs
      }
    ]
  }

  return explorer
    .recordTransaction(raw, {
      ingestionSource: "channel1_credit_ledger",
      ownerAccountId: input.accountId,
      isGatewayAcid: true,
      nowMs: input.nowMs
    })
    .pipe(
      Effect.flatMap((txRes) => {
        if (input.upstreamCogsMicros === undefined) return Effect.void
        if (
          !isEligibleForGrossMarginTreasury({
            revenueKind: input.revenueKind,
            reason: input.reason,
            directPluginSplit: input.directPluginSplit,
            pylonSwarmSplit: input.pylonSwarmSplit
          })
        ) {
          return Effect.void
        }
        const realizedPaygMicros =
          input.paygDebitedMicros !== undefined
            ? Math.max(0, Math.trunc(input.paygDebitedMicros))
            : input.amountMicros
        if (realizedPaygMicros <= 0) return Effect.void
        const proportionalCogsMicros =
          input.amountMicros > 0
            ? Math.round((input.upstreamCogsMicros * realizedPaygMicros) / input.amountMicros)
            : 0
        return recordGrossMarginTreasuryAllocationInExplorer(explorer, {
          anchorSeed: `turn_margin:${input.entryId}`,
          realizedCloudRevenueMicros: realizedPaygMicros,
          upstreamCogsMicros: proportionalCogsMicros,
          revenueKind: input.revenueKind ?? "cloud_inference",
          reason: input.reason,
          directPluginSplit: input.directPluginSplit,
          pylonSwarmSplit: input.pylonSwarmSplit,
          policy: input.treasuryPolicy,
          nowMs: input.nowMs,
          buyerAccountId: input.accountId,
          buyerProfile: input.profile,
          parentTxId: txRes.tx.txId,
          sourceProofRef: input.entryId
        }).pipe(Effect.asVoid)
      }),
      Effect.orElseSucceed(() => undefined)
    )
}

export const recordSponsoredConciergeTurnInExplorer = (
  explorer: ExplorerLedgerServiceApi | null | undefined,
  input: {
    readonly requestId: string
    readonly accountId: string
    readonly model: string
    readonly sponsoredMicros: number
    readonly nowMs: number
  }
): Effect.Effect<void> => {
  if (!explorer || input.sponsoredMicros <= 0) return Effect.void
  const raw: RawExplorerTransactionInput = {
    settlementAnchorKey: computeSettlementAnchorKey({
      kind: "oa_sponsor",
      requestId: input.requestId
    }),
    parentTxId: null,
    txKind: "cloud_inference_or_sponsored_turn",
    status: "settled",
    rail: "oa_sponsorship_pool",
    primaryUnit: "usd_micros",
    realBitcoinMoved: false,
    verificationTier: "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: input.nowMs,
    settledAtMs: input.nowMs,
    summary: `Sponsored Earn Mode Concierge turn (${input.model})`,
    conservation: {
      grossInMsat: 0,
      settledPayeesMsat: 0,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: input.sponsoredMicros,
      settledPayeesUsdMicros: input.sponsoredMicros,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "earn_concierge_turn",
      primaryArtifactKey: `model:${input.model}`,
      artifactLabel: input.model
    },
    legs: [
      {
        direction: "debit",
        actorKey: "pool:openagents_sponsorship",
        counterpartyActorKey: "pool:openagents_inference_gateway",
        legDisclosureLevel: "L0_public_full",
        role: "sponsorship_pool",
        shareBps: 10000,
        amountMsat: 0,
        amountSats: 0,
        amountUsdMicros: input.sponsoredMicros,
        status: "settled",
        workKind: "earn_concierge_turn",
        artifactKey: `model:${input.model}`
      },
      {
        direction: "credit",
        actorKey: "pool:openagents_inference_gateway",
        counterpartyActorKey: "pool:openagents_sponsorship",
        legDisclosureLevel: "L0_public_full",
        role: "inference_gateway",
        shareBps: 10000,
        amountMsat: 0,
        amountSats: 0,
        amountUsdMicros: input.sponsoredMicros,
        status: "settled",
        workKind: "earn_concierge_turn",
        artifactKey: `model:${input.model}`
      }
    ],
    proofs: [
      {
        kind: "oa_gateway_usage_receipt",
        ref: input.requestId,
        verifiedAtMs: input.nowMs
      }
    ]
  }

  return explorer
    .recordTransaction(raw, {
      ingestionSource: "channel1_earn_concierge",
      ownerAccountId: input.accountId,
      isGatewayAcid: true,
      nowMs: input.nowMs
    })
    .pipe(
      Effect.asVoid,
      Effect.orElseSucceed(() => undefined)
    )
}

export const recordDataBrokerSaleInExplorer = (
  explorer: ExplorerLedgerServiceApi | undefined,
  input: {
    readonly sellerAccountId: string
    readonly sellerPubkeyHex: string
    readonly visibility: "public" | "private"
    readonly attribution: "npub" | "anonymous" | "none"
    readonly settledSats: number
    readonly acceptedTraceCount: number
    readonly firstStepsDigest: string
    readonly quoteId: string
    readonly paymentHash: string
    readonly preimage: string
    readonly agreementEventId: string
    readonly settledAtMs: number
  }
): Effect.Effect<void> => {
  if (!explorer || input.settledSats <= 0) return Effect.void
  const sellerDisc = mapTraceAttributionToDisclosure(input.attribution, input.visibility)
  let sellerActor = pseudonymizeExplorerAccountKey(input.sellerAccountId)
  if (/^[0-9a-f]{64}$/i.test(input.sellerPubkeyHex)) {
    try {
      sellerActor = `npub:${pubkeyHexToNpub(input.sellerPubkeyHex.toLowerCase())}`
    } catch {
      sellerActor = pseudonymizeExplorerAccountKey(input.sellerAccountId)
    }
  }
  const msat = input.settledSats * 1000
  const artKey = `atif:${input.firstStepsDigest}`

  const raw: RawExplorerTransactionInput = {
    settlementAnchorKey: computeSettlementAnchorKey({
      kind: "lightning",
      paymentHashHex: input.paymentHash
    }),
    parentTxId: null,
    txKind: "earn_trace_sale",
    status: "settled",
    rail: "lightning_bolt11",
    primaryUnit: "sats",
    realBitcoinMoved: true,
    verificationTier: "tier_3_rail_or_share2_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: input.settledAtMs,
    settledAtMs: input.settledAtMs,
    summary: `OpenAgents Data Broker purchased ${input.acceptedTraceCount} ATIF trace(s)`,
    conservation: {
      grossInMsat: msat,
      settledPayeesMsat: msat,
      feeMsat: 0,
      buyerRefundMsat: 0,
      carriedForwardMsat: 0,
      grossInUsdMicros: 0,
      settledPayeesUsdMicros: 0,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: true
    },
    work: {
      workKind: "atif_trace",
      primaryArtifactKey: artKey,
      artifactLabel: `Quote ${input.quoteId}`,
      metrics: {
        traceCount: input.acceptedTraceCount,
        visibility: input.visibility
      }
    },
    legs: [
      {
        direction: "debit",
        actorKey: "pool:openagents_data_broker",
        counterpartyActorKey: sellerActor,
        legDisclosureLevel: "L0_public_full",
        role: "trace_buyer",
        shareBps: 10000,
        amountMsat: msat,
        amountSats: input.settledSats,
        amountUsdMicros: 0,
        status: "settled",
        workKind: "atif_trace",
        artifactKey: artKey,
        memo: `Quote ${input.quoteId}`
      },
      {
        direction: "credit",
        actorKey: sellerActor,
        counterpartyActorKey: "pool:openagents_data_broker",
        legDisclosureLevel: sellerDisc,
        role: "trace_seller",
        shareBps: 10000,
        amountMsat: msat,
        amountSats: input.settledSats,
        amountUsdMicros: 0,
        status: "settled",
        workKind: "atif_trace",
        artifactKey: artKey,
        memo: `ATIF trace sale (${input.visibility})`
      }
    ],
    proofs: [
      {
        kind: "bolt11_preimage",
        ref: input.preimage,
        verifiedAtMs: input.settledAtMs
      },
      {
        kind: "nostr_kind_31920",
        ref: input.agreementEventId,
        verifiedAtMs: input.settledAtMs
      }
    ]
  }

  return explorer
    .recordTransaction(raw, {
      ingestionSource: "channel1_data_broker",
      ownerAccountId: input.sellerAccountId,
      ownerPubkeyHex: input.sellerPubkeyHex,
      hasRailOrShare2Proof: true,
      isGatewayAcid: true,
      nowMs: input.settledAtMs
    })
    .pipe(
      Effect.asVoid,
      Effect.orElseSucceed(() => undefined)
    )
}

export const recordSwarmSettlementInExplorer = (
  explorer: ExplorerLedgerServiceApi | undefined,
  input: SwarmTurnSettlementInput,
  result: SwarmTurnSettlementResult
): Effect.Effect<void> => {
  if (!explorer || result.idempotentReplay) return Effect.void
  const buyerActor = pseudonymizeExplorerAccountKey(result.buyerAccountId)
  const isStrike = result.verdict === "strike"
  const modelSlug = input.model ?? "openagents/pq4a"
  const totalUsd = result.plan.totalBuyerDebitMicros

  const rawSparkRef = input.sparkTransferId?.trim() || ""
  const sparkRef = hasVerifiedTreasuryBitcoinProof(rawSparkRef) ? rawSparkRef : ""
  const preimageRef =
    input.bolt11PreimageHex &&
    /^[0-9a-f]{64}$/i.test(input.bolt11PreimageHex.trim()) &&
    !/^0+$/.test(input.bolt11PreimageHex.trim())
      ? input.bolt11PreimageHex.trim().toLowerCase()
      : ""
  const hasRealBtcProof = sparkRef.length > 0 || preimageRef.length === 64

  const legs: Array<RawExplorerTransactionLegInput> = [
    {
      direction: "debit",
      actorKey: buyerActor,
      counterpartyActorKey: "pool:openagents_swarm_clearing",
      legDisclosureLevel: "L1_public_pseudonymous",
      role: "payer",
      shareBps: 10000,
      amountMsat: hasRealBtcProof ? totalUsd : 0,
      amountSats: hasRealBtcProof ? Math.floor(totalUsd / 1000) : 0,
      amountUsdMicros: totalUsd,
      status: "settled",
      workKind: "pylon_swarm_inference",
      artifactKey: `model:${modelSlug}`
    }
  ]

  let settledPayeesUsd = 0
  for (const sLeg of result.legs) {
    const shareBps =
      totalUsd > 0 ? Math.round((sLeg.allocatedMicros * 10000) / totalUsd) : 0
    const recActor =
      sLeg.role === "platform" || !sLeg.recipientAccountId
        ? "pool:openagents_swarm_clearing"
        : pseudonymizeExplorerAccountKey(sLeg.recipientAccountId)
    const isPool = recActor.startsWith("pool:")
    if (sLeg.status === "withheld") {
      legs.push({
        direction: "withheld",
        actorKey: recActor,
        counterpartyActorKey: buyerActor,
        legDisclosureLevel: isPool ? "L0_public_full" : "L1_public_pseudonymous",
        role: sLeg.role,
        shareBps,
        amountMsat: hasRealBtcProof ? sLeg.withheldMicros : 0,
        amountSats: hasRealBtcProof ? Math.floor(sLeg.withheldMicros / 1000) : 0,
        amountUsdMicros: sLeg.withheldMicros,
        status: "withheld_strike",
        workKind: "pylon_swarm_inference",
        artifactKey: `model:${modelSlug}`
      })
    } else {
      settledPayeesUsd += sLeg.paidMicros
      legs.push({
        direction: "credit",
        actorKey: recActor,
        counterpartyActorKey: buyerActor,
        legDisclosureLevel: isPool ? "L0_public_full" : "L1_public_pseudonymous",
        role: sLeg.role,
        shareBps,
        amountMsat: hasRealBtcProof ? sLeg.paidMicros : 0,
        amountSats: hasRealBtcProof ? Math.floor(sLeg.paidMicros / 1000) : 0,
        amountUsdMicros: sLeg.paidMicros,
        status: "settled",
        workKind: "pylon_swarm_inference",
        artifactKey: `model:${modelSlug}`
      })
    }
  }

  if (result.plan.buyerRefundMicros > 0) {
    legs.push({
      direction: "refund",
      actorKey: buyerActor,
      counterpartyActorKey: "pool:openagents_swarm_clearing",
      legDisclosureLevel: "L1_public_pseudonymous",
      role: "buyer_refund",
      shareBps:
        totalUsd > 0 ? Math.round((result.plan.buyerRefundMicros * 10000) / totalUsd) : 0,
      amountMsat: hasRealBtcProof ? result.plan.buyerRefundMicros : 0,
      amountSats: hasRealBtcProof ? Math.floor(result.plan.buyerRefundMicros / 1000) : 0,
      amountUsdMicros: result.plan.buyerRefundMicros,
      status: "refunded",
      workKind: "pylon_swarm_inference",
      artifactKey: `model:${modelSlug}`
    })
  }

  const realBitcoinMoved = hasRealBtcProof && settledPayeesUsd > 0
  const grossInMsat = realBitcoinMoved ? settledPayeesUsd + result.plan.buyerRefundMicros : 0
  const settledPayeesMsat = realBitcoinMoved ? settledPayeesUsd : 0
  const buyerRefundMsat = realBitcoinMoved ? result.plan.buyerRefundMicros : 0

  const raw: RawExplorerTransactionInput = {
    settlementAnchorKey: computeSettlementAnchorKey({
      kind: "swarm_usd",
      receiptId: result.receiptId
    }),
    parentTxId: null,
    txKind: "pylon_swarm_nleg_settlement",
    status: isStrike ? "slashed_strike" : "settled",
    rail: hasRealBtcProof ? "x402_dual_rail" : "oa_usd_credits",
    primaryUnit: "usd_micros",
    realBitcoinMoved,
    verificationTier: hasRealBtcProof
      ? "tier_3_rail_or_share2_verified"
      : "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: result.settledAtMs,
    settledAtMs: result.settledAtMs,
    summary: isStrike
      ? `Pylon swarm turn strike-withheld (${modelSlug}, validator paid)`
      : `Pylon swarm ${result.legs.length}-leg settlement (${modelSlug})`,
    conservation: {
      grossInMsat,
      settledPayeesMsat,
      feeMsat: 0,
      buyerRefundMsat,
      carriedForwardMsat: 0,
      grossInUsdMicros: totalUsd,
      settledPayeesUsdMicros: settledPayeesUsd,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: result.plan.buyerRefundMicros,
      conserved: true
    },
    work: {
      workKind: "pylon_swarm_inference",
      primaryArtifactKey: `model:${modelSlug}`,
      artifactLabel: modelSlug,
      metrics: {
        promptTokens: input.promptTokens,
        completionTokens: input.completionTokens,
        verdict: result.verdict,
        ...(input.executionPlane ? { executionPlane: input.executionPlane } : {})
      }
    },
    legs,
    proofs: [
      {
        kind: "oa_gateway_usage_receipt",
        ref: result.receiptId,
        verifiedAtMs: result.settledAtMs
      },
      ...(sparkRef.length > 0
        ? [{ kind: "spark_transfer" as const, ref: sparkRef, verifiedAtMs: result.settledAtMs }]
        : []),
      ...(preimageRef.length === 64
        ? [{ kind: "bolt11_preimage" as const, ref: preimageRef, verifiedAtMs: result.settledAtMs }]
        : [])
    ]
  }

  return explorer
    .recordTransaction(raw, {
      ingestionSource: "channel1_swarm_dual_ledger",
      ownerAccountId: result.buyerAccountId,
      hasRailOrShare2Proof: hasRealBtcProof,
      isGatewayAcid: true,
      nowMs: result.settledAtMs
    })
    .pipe(
      Effect.asVoid,
      Effect.orElseSucceed(() => undefined)
    )
}
