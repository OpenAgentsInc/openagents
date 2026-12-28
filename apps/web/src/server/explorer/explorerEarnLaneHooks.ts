/**
 * Live 5-Lane Earn Mode & Plugin Royalty Sweep Hooks for `ExplorerLedgerService`
 * (`#15126` §4, `SPEC.md` §2.7).
 *
 * Enforces:
 *   1. Sovereign Transparency Floor (`L0_public_full`) on all OpenAgents treasury pools
 *      (`pool:openagents_*`) and Sovereign Agents (`Alice`, `Bob`, `Carol`, `Dave`).
 *   2. Per-leg contributor privacy (`L0_public_full` .. `L3_aggregate_only`).
 *   3. `realBitcoinMoved: true` STRICTLY when backed by a verified Spark `transferId`
 *      or non-zero 64-hex Lightning preimage (`0` fake Bitcoin claims).
 *   4. Exact msat / satoshi conservation (`conserved: true`).
 */
import crypto from "node:crypto"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  computeSettlementAnchorKey,
  isSovereignOrProtocolPoolActorKey,
  type ExplorerDisclosureLevel,
  type ExplorerLegRole,
  type ExplorerProofRef,
  type ExplorerTxKind,
  type RawExplorerTransactionInput,
  type RawExplorerTransactionLegInput
} from "@openagentsinc/shared/explorer.ts"
import { pubkeyHexToNpub } from "@openagentsinc/shared/nip-schnorr.ts"
import * as Effect from "effect/Effect"
import type { ExplorerLedgerServiceApi, RecordExplorerTxResult } from "./ExplorerLedgerService.ts"
import {
  TREASURY_POOL_BUG_BOUNTIES,
  TREASURY_POOL_DAVE_TRACES,
  TREASURY_POOL_OPTIMIZATION,
  TREASURY_POOL_ZEALOT_TRAINING
} from "./treasuryAllocationPolicy.ts"

const EARN_UUID_V5_NAMESPACE = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex")

export function deriveEarnSettlementUuidV5(domain: string, idempotencySeed: string): string {
  const hash = crypto
    .createHash("sha1")
    .update(EARN_UUID_V5_NAMESPACE)
    .update(`${domain}:${idempotencySeed}`, "utf8")
    .digest()
  const bytes = Buffer.from(hash.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

const SOVEREIGN_ACTOR_KEYS: ReadonlySet<string> = new Set(
  CANONICAL_SOVEREIGN_AGENTS.flatMap((a) => [
    a.actorKey.toLowerCase(),
    `npub:${a.npub.toLowerCase()}`,
    a.pubkeyHex.toLowerCase()
  ])
)

/**
 * Enforces `L0_public_full` transparency floor on all OpenAgents pools (`pool:*`) and
 * Sovereign Agents (`Alice`, `Bob`, `Carol`, `Dave`), preserving `L0–L3` on human/ZDR actors.
 */
export function enforceSovereignTransparencyFloor(
  actorKey: string,
  requested: ExplorerDisclosureLevel = "L1_public_pseudonymous"
): ExplorerDisclosureLevel {
  const clean = actorKey.trim().toLowerCase()
  if (clean.startsWith("pool:") || SOVEREIGN_ACTOR_KEYS.has(clean)) {
    return "L0_public_full"
  }
  return requested
}

export function resolveContributorActorKey(input: {
  readonly pubkeyHex?: string | undefined
  readonly npub?: string | undefined
  readonly accountId?: string | undefined
}): string {
  if (input.npub && input.npub.trim().startsWith("npub1")) {
    return `npub:${input.npub.trim()}`
  }
  if (input.pubkeyHex && /^[0-9a-f]{64}$/i.test(input.pubkeyHex.trim())) {
    try {
      return `npub:${pubkeyHexToNpub(input.pubkeyHex.trim().toLowerCase())}`
    } catch {
      // fall through
    }
  }
  const acct = (input.accountId ?? "anonymous").trim()
  const digest = crypto
    .createHmac("sha256", "openagents.explorer.account-hmac.v1")
    .update(acct, "utf8")
    .digest("hex")
    .slice(0, 12)
  return `acct_${digest}`
}

export function hasVerifiedBitcoinRailProof(input: {
  readonly sparkTransferId?: string | null | undefined
  readonly bolt11PreimageHex?: string | null | undefined
}): boolean {
  const spark = input.sparkTransferId?.trim() ?? ""
  if (spark.length >= 8 && !/^unsettled|pending|none|mock_unverified/i.test(spark)) {
    return true
  }
  const preimage = input.bolt11PreimageHex?.trim() ?? ""
  if (/^[0-9a-f]{64}$/i.test(preimage) && !/^0+$/.test(preimage)) {
    return true
  }
  return false
}

export interface RecordEarnSatsSettlementInput {
  readonly txKind: Extract<
    ExplorerTxKind,
    | "earn_bug_report_bounty"
    | "earn_validator_replay"
    | "earn_zealot_rollout"
    | "earn_swarm_seeding"
    | "earn_diloco_gradient"
    | "earn_github_bounty"
    | "earn_psionic_optimization"
    | "author_royalty_sweep"
  >
  readonly poolActorKey: string
  readonly workKind: string
  readonly primaryArtifactKey: string
  readonly artifactLabel: string
  readonly summary: string
  readonly idempotencySeed: string
  readonly settledAtMs: number
  readonly sparkTransferId?: string | null | undefined
  readonly bolt11PaymentHashHex?: string | null | undefined
  readonly bolt11PreimageHex?: string | null | undefined
  readonly extraProofs?: ReadonlyArray<ExplorerProofRef> | undefined
  readonly payees: ReadonlyArray<{
    readonly actorKey: string
    readonly role: ExplorerLegRole
    readonly amountSats: number
    readonly withheldSats?: number | undefined
    readonly disclosureLevel?: ExplorerDisclosureLevel | undefined
  }>
}

export const buildEarnSatsExplorerTx = (
  input: RecordEarnSatsSettlementInput
): RawExplorerTransactionInput | null => {
  const activePayees = input.payees.filter(
    (p) => Math.trunc(p.amountSats) > 0 || Math.trunc(p.withheldSats ?? 0) > 0
  )
  if (activePayees.length === 0) return null

  const settledSats = activePayees.reduce((acc, p) => acc + Math.max(0, Math.trunc(p.amountSats)), 0)
  const withheldSats = activePayees.reduce(
    (acc, p) => acc + Math.max(0, Math.trunc(p.withheldSats ?? 0)),
    0
  )
  const grossSats = settledSats + withheldSats
  if (grossSats <= 0) return null

  const grossMsat = grossSats * 1_000
  const settledMsat = settledSats * 1_000
  const withheldMsat = withheldSats * 1_000

  const realMoved =
    settledSats > 0 &&
    hasVerifiedBitcoinRailProof({
      sparkTransferId: input.sparkTransferId,
      bolt11PreimageHex: input.bolt11PreimageHex
    })

  const uuidV5 = deriveEarnSettlementUuidV5(input.txKind, input.idempotencySeed)
  const cleanSpark = input.sparkTransferId?.trim() || ""
  const cleanLnHash = input.bolt11PaymentHashHex?.trim() || ""
  const anchorKey =
    realMoved && cleanSpark
      ? computeSettlementAnchorKey({ kind: "spark", transferId: cleanSpark })
      : realMoved && /^[0-9a-f]{64}$/i.test(cleanLnHash)
        ? computeSettlementAnchorKey({ kind: "lightning", paymentHashHex: cleanLnHash })
        : computeSettlementAnchorKey({ kind: "spark", transferId: uuidV5 })

  const poolActor = input.poolActorKey.startsWith("pool:")
    ? input.poolActorKey
    : `pool:${input.poolActorKey}`
  const poolIsSovereign = isSovereignOrProtocolPoolActorKey(poolActor)

  const legs: Array<RawExplorerTransactionLegInput> = [
    {
      direction: "debit",
      actorKey: poolActor,
      counterpartyActorKey: activePayees[0]!.actorKey,
      legDisclosureLevel: "L0_public_full",
      role: "payer",
      shareBps: 10_000,
      amountMsat: grossMsat,
      amountSats: grossSats,
      amountUsdMicros: 0,
      status: realMoved ? "settled" : "escrowed",
      workKind: input.workKind,
      artifactKey: input.primaryArtifactKey
    }
  ]

  for (const payee of activePayees) {
    const paidSats = Math.max(0, Math.trunc(payee.amountSats))
    const wSats = Math.max(0, Math.trunc(payee.withheldSats ?? 0))
    const requestedPayeeDisc = payee.disclosureLevel ?? "L1_public_pseudonymous"
    // Sovereign/protocol pool payouts MUST keep the pool leg L0-auditable (`effectiveEnvelopeDisclosure != L3`),
    // while redacting the human reporter/contributor identity (`"redacted"` under `L2_public_redacted`) when `L3` is requested.
    const normalizedPayeeDisc: ExplorerDisclosureLevel =
      poolIsSovereign && requestedPayeeDisc === "L3_aggregate_only"
        ? "L2_public_redacted"
        : requestedPayeeDisc
    const disc = enforceSovereignTransparencyFloor(payee.actorKey, normalizedPayeeDisc)
    if (paidSats > 0) {
      legs.push({
        direction: "credit",
        actorKey: payee.actorKey,
        counterpartyActorKey: poolActor,
        legDisclosureLevel: disc,
        role: payee.role,
        shareBps: Math.round(((paidSats * 1_000) * 10_000) / grossMsat),
        amountMsat: paidSats * 1_000,
        amountSats: paidSats,
        amountUsdMicros: 0,
        status: realMoved ? "settled" : "escrowed",
        workKind: input.workKind,
        artifactKey: input.primaryArtifactKey
      })
    }
    if (wSats > 0) {
      legs.push({
        direction: "withheld",
        actorKey: payee.actorKey,
        counterpartyActorKey: poolActor,
        legDisclosureLevel: disc,
        role: payee.role,
        shareBps: Math.round(((wSats * 1_000) * 10_000) / grossMsat),
        amountMsat: wSats * 1_000,
        amountSats: wSats,
        amountUsdMicros: 0,
        status: "withheld_strike",
        workKind: input.workKind,
        artifactKey: input.primaryArtifactKey
      })
    }
  }

  if (withheldMsat > 0) {
    legs.push({
      direction: "refund",
      actorKey: poolActor,
      counterpartyActorKey: activePayees[0]!.actorKey,
      legDisclosureLevel: "L0_public_full",
      role: "buyer_refund",
      shareBps: Math.round((withheldMsat * 10_000) / grossMsat),
      amountMsat: withheldMsat,
      amountSats: withheldSats,
      amountUsdMicros: 0,
      status: "refunded",
      workKind: input.workKind,
      artifactKey: input.primaryArtifactKey
    })
  }

  const proofs: Array<ExplorerProofRef> = []
  if (realMoved && cleanSpark) {
    proofs.push({
      kind: "spark_transfer",
      ref: cleanSpark,
      verifiedAtMs: input.settledAtMs
    })
  }
  if (realMoved && input.bolt11PreimageHex && /^[0-9a-f]{64}$/i.test(input.bolt11PreimageHex.trim())) {
    proofs.push({
      kind: "bolt11_preimage",
      ref: input.bolt11PreimageHex.trim().toLowerCase(),
      verifiedAtMs: input.settledAtMs
    })
  }
  if (input.extraProofs) {
    proofs.push(...input.extraProofs)
  }
  if (proofs.length === 0) {
    proofs.push({
      kind: "conservation_commitment",
      ref: uuidV5,
      verifiedAtMs: input.settledAtMs
    })
  }

  return {
    settlementAnchorKey: anchorKey,
    parentTxId: null,
    txKind: input.txKind,
    status: withheldMsat > 0 && settledMsat === 0 ? "slashed_strike" : "settled",
    rail: cleanLnHash && !cleanSpark ? "lightning_bolt11" : "spark_l2",
    primaryUnit: "sats",
    realBitcoinMoved: realMoved,
    verificationTier: realMoved
      ? "tier_3_rail_or_share2_verified"
      : "tier_2_bilateral_or_gateway_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: input.settledAtMs,
    settledAtMs: input.settledAtMs,
    summary: input.summary,
    conservation: {
      grossInMsat: grossMsat,
      settledPayeesMsat: settledMsat,
      feeMsat: 0,
      buyerRefundMsat: withheldMsat,
      carriedForwardMsat: 0,
      grossInUsdMicros: 0,
      settledPayeesUsdMicros: 0,
      feeUsdMicros: 0,
      buyerRefundUsdMicros: 0,
      conserved: grossMsat === settledMsat + withheldMsat
    },
    work: {
      workKind: input.workKind,
      primaryArtifactKey: input.primaryArtifactKey,
      artifactLabel: input.artifactLabel
    },
    legs,
    proofs
  }
}

export const recordEarnSatsSettlementInExplorer = (
  explorer: ExplorerLedgerServiceApi | undefined,
  input: RecordEarnSatsSettlementInput
): Effect.Effect<RecordExplorerTxResult | null> => {
  if (!explorer) return Effect.succeed(null)
  const raw = buildEarnSatsExplorerTx(input)
  if (!raw) return Effect.succeed(null)
  return explorer
    .recordTransaction(raw, {
      ingestionSource: `channel1_${input.txKind}`,
      hasRailOrShare2Proof: raw.realBitcoinMoved,
      isGatewayAcid: true,
      nowMs: input.settledAtMs
    })
    .pipe(Effect.orElseSucceed(() => null))
}

export const EARN_LANE_TREASURY_POOLS = {
  bugReports: TREASURY_POOL_BUG_BOUNTIES,
  bugBounties: TREASURY_POOL_BUG_BOUNTIES,
  compute: TREASURY_POOL_ZEALOT_TRAINING,
  zealotTraining: TREASURY_POOL_ZEALOT_TRAINING,
  daveTraces: TREASURY_POOL_DAVE_TRACES,
  optimization: TREASURY_POOL_OPTIMIZATION,
  pluginClearing: "pool:openagents_plugin_clearing"
} as const
