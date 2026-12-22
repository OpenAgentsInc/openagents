/**
 * Pure deterministic projections mapping `@openagentsinc/shared/explorer.ts`
 * records into Darklit v2 + Unit-ported `DataflowGraphSpec`
 * (`openagents.dataflow-graph.v1`) and radial `SplineGraph` peer topology
 * (`#15023`, `EX-06`).
 *
 * Enforces:
 *  - Strict "No Receipt, No Light" (`isDereferenceableDataflowRef`): conduits
 *    enter `status: "evidence_backed"` (`flowRate > 0`) ONLY when
 *    `verificationTier` is `tier_2` or `tier_3` AND `tx.proofs` contains a
 *    public-safe dereferenceable ref (`spark:...`, `ln:...`, `btc:...`,
 *    `nostr:...`, `x402:...`, `credit:...` — never raw `lnbc` or local paths).
 *    `tier_1` unilateral claims stay `status: "warn"`, `flowRate: 0` (still).
 *  - `PA_VERDICT_STRIKE` (`withheld_strike`) legs emit `status: "blocked"`,
 *    `flowRate: 0` (coral stroke).
 *  - Refunds (`direction === "refund"`, `earn_trace_refund`) and royalty sweeps
 *    (`author_royalty_sweep`, `carried_forward_dust`) emit `feedback: true`
 *    return arcs.
 *  - Graduated privacy (`L0`..`L3`): `L1`/`L2` actors collapse into dim
 *    `Private peers` in radial topology, and closed-epoch `L3` rollups render
 *    as `Confidential Rollup` / `Confidential pool` without deanonymizing.
 */
import {
  EXPLORER_TX_KIND_LABELS,
  resolveKnownSovereignAgent,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerLegRole,
  type ExplorerPrimaryUnit,
  type ExplorerProofKind,
  type ExplorerProofRef,
  type ExplorerRail,
  type ExplorerRollupBucket,
  type ExplorerTransactionLeg,
  type ExplorerTransactionV1,
  type ExplorerTxKind,
  type ExplorerVerificationTier
} from "@openagentsinc/shared/explorer.ts"
import {
  DATAFLOW_GRAPH_SCHEMA_VERSION,
  isDereferenceableDataflowRef,
  type DataflowGraphSpec,
  type DataflowLink,
  type DataflowLinkStatus,
  type DataflowPin,
  type DataflowRing,
  type DataflowUnit
} from "../DataflowGraphCore.ts"
import type { SplineGraphEdge, SplineGraphNode, SplineGraphRing } from "../SplineGraph.ts"
import { formatSats, formatSatsNumber, truncateWalletMiddle } from "../wallet/contracts.ts"

export const EXPLORER_GRAPH_MAX_UNITS = 48 as const
export const EXPLORER_GRAPH_MAX_LINKS = 96 as const

// ---------------------------------------------------------------------------
// Formatting & Safe Proof Reference Helpers
// ---------------------------------------------------------------------------

const RAW_SECRET_OR_INVOICE_RE =
  /\b(?:lnbc|lntb|lnsb|lnbcrt|lnurl1|nsec1|bfshare1|bfgroup1|xprv|tprv|oa_sk_|wos_|cus_|pi_)[0-9a-z_-]*/i

const UNSAFE_PATH_OR_PII_RE =
  /(?:^\/|[A-Za-z]:\\|^file:\/\/|\s|[^\s@]+@[^\s@]+\.[^\s@]+)/i

const ALLOWED_EVIDENCE_PREFIX_RE = /^(?:spark|ln|btc|nostr|x402|credit):[A-Za-z0-9._:-]{3,200}$/i

const sanitizeRefToken = (raw: string): string =>
  raw
    .trim()
    .replace(/[^A-Za-z0-9._:-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96)

const proofPrefixForKind = (kind: ExplorerProofKind): "spark" | "ln" | "btc" | "nostr" | "x402" | "credit" | null => {
  switch (kind) {
    case "spark_transfer":
      return "spark"
    case "bolt11_preimage":
      return "ln"
    case "bitcoin_l1_outpoint":
      return "btc"
    case "nostr_kind_3191":
    case "nostr_kind_3189":
    case "nostr_kind_30180":
    case "nostr_kind_30192":
    case "nostr_kind_30212":
    case "nostr_kind_31920":
    case "nostr_kind_38000":
    case "nostr_kind_38004":
      return "nostr"
    case "x402_capability_receipt":
    case "capability_payout_v1":
    case "stack_quarantine_receipt":
      return "x402"
    case "oa_credit_ledger_entry":
    case "oa_gateway_usage_receipt":
    case "stripe_checkout_session":
      return "credit"
    case "conservation_commitment":
      return null
  }
}

/**
 * Normalizes a single `ExplorerProofRef` into a safe dereferenceable dataflow
 * reference (`spark:...`, `ln:...`, `btc:...`, `nostr:...`, `x402:...`, `credit:...`),
 * rejecting raw `lnbc` BOLT11 strings, secrets, local paths, emails, and bare numbers.
 */
export const toSafeExplorerProofRef = (proof: ExplorerProofRef): string | null => {
  const trimmed = proof.ref.trim()
  if (trimmed.length < 3 || trimmed.length > 240) return null
  if (RAW_SECRET_OR_INVOICE_RE.test(trimmed)) return null
  if (UNSAFE_PATH_OR_PII_RE.test(trimmed)) return null

  if (ALLOWED_EVIDENCE_PREFIX_RE.test(trimmed)) {
    const body = trimmed.slice(trimmed.indexOf(":") + 1)
    if (body.length < 3 || RAW_SECRET_OR_INVOICE_RE.test(body)) return null
    return isDereferenceableDataflowRef(trimmed) ? trimmed : null
  }

  // Reject any other unknown scheme or raw path-like string
  if (trimmed.includes(":") && proof.kind !== "bitcoin_l1_outpoint") {
    return null
  }

  const prefix = proofPrefixForKind(proof.kind)
  if (prefix === null) return null
  const candidate = `${prefix}:${trimmed}`
  if (!ALLOWED_EVIDENCE_PREFIX_RE.test(candidate)) return null
  return isDereferenceableDataflowRef(candidate) ? candidate : null
}

export const isVerifiedExplorerTier = (tier: ExplorerVerificationTier): boolean =>
  tier === "tier_2_bilateral_or_gateway_verified" ||
  tier === "tier_3_rail_or_share2_verified"

/**
 * Extracts public-safe dereferenceable proof refs ONLY when `tx.verificationTier`
 * is `tier_2` or `tier_3`. Unilateral `tier_1` claims and `tier_0` quarantined
 * records return `[]` ("No Receipt, No Light").
 */
export const extractSafeExplorerEvidenceRefs = (
  tx: Pick<ExplorerTransactionV1, "verificationTier" | "proofs">
): ReadonlyArray<string> => {
  if (!isVerifiedExplorerTier(tx.verificationTier)) return []
  const out: Array<string> = []
  const seen = new Set<string>()
  for (const proof of tx.proofs) {
    const safe = toSafeExplorerProofRef(proof)
    if (safe !== null && !seen.has(safe)) {
      seen.add(safe)
      out.push(safe)
    }
  }
  return out
}

export const formatUsdMicros = (usdMicros: number): string => {
  if (!Number.isFinite(usdMicros) || usdMicros <= 0) return "$0.00"
  const dollars = usdMicros / 1_000_000
  if (dollars >= 0.01) {
    return `$${dollars.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`
  }
  const trimmed = dollars.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")
  return `$${trimmed}`
}

export const formatMsat = (msat: number): string => {
  const clamped = Number.isFinite(msat) ? Math.max(0, Math.floor(msat)) : 0
  return `${clamped.toLocaleString("en-US")} msat`
}

export interface FormatExplorerAmountInput {
  readonly amountSats?: number | null | undefined
  readonly amountMsat?: number | null | undefined
  readonly amountUsdMicros?: number | null | undefined
  readonly amountBand?: string | null | undefined
  readonly primaryUnit?: ExplorerPrimaryUnit | undefined
  readonly sign?: "+" | "-" | "" | undefined
}

export const formatExplorerAmount = (input: FormatExplorerAmountInput): string => {
  const prefix = input.sign ?? ""
  const hasExact =
    (input.amountSats !== null && input.amountSats !== undefined) ||
    (input.amountMsat !== null && input.amountMsat !== undefined) ||
    (input.amountUsdMicros !== null && input.amountUsdMicros !== undefined)

  if (!hasExact && input.amountBand) {
    return input.amountBand
  }

  const unit = input.primaryUnit ?? "sats"
  if (unit === "usd_micros") {
    return `${prefix}${formatUsdMicros(input.amountUsdMicros ?? 0)}`
  }
  if (unit === "msat") {
    return `${prefix}${formatMsat(input.amountMsat ?? (input.amountSats ?? 0) * 1000)}`
  }
  const msat = input.amountMsat ?? null
  if (
    (input.amountSats === null || input.amountSats === undefined || input.amountSats === 0) &&
    msat !== null &&
    msat > 0 &&
    msat % 1000 !== 0
  ) {
    return `${prefix}${formatMsat(msat)}`
  }
  const sats =
    input.amountSats !== null && input.amountSats !== undefined
      ? input.amountSats
      : msat !== null
        ? Math.floor(msat / 1000)
        : 0
  return `${prefix}${formatSats(sats)}`
}

export const formatExplorerTxAmount = (tx: ExplorerTransactionV1): string => {
  if (tx.conservation === null && tx.amountBand !== null) {
    return tx.amountBand
  }
  if (tx.conservation !== null) {
    return formatExplorerAmount({
      amountSats: Math.floor(tx.conservation.grossInMsat / 1000),
      amountMsat: tx.conservation.grossInMsat,
      amountUsdMicros: tx.conservation.grossInUsdMicros,
      amountBand: tx.amountBand,
      primaryUnit: tx.primaryUnit
    })
  }
  const creditMsat = tx.legs
    .filter((l) => l.direction === "credit")
    .reduce((sum, l) => sum + (l.amountMsat ?? 0), 0)
  const creditUsd = tx.legs
    .filter((l) => l.direction === "credit")
    .reduce((sum, l) => sum + (l.amountUsdMicros ?? 0), 0)
  return formatExplorerAmount({
    amountSats: Math.floor(creditMsat / 1000),
    amountMsat: creditMsat,
    amountUsdMicros: creditUsd,
    amountBand: tx.amountBand,
    primaryUnit: tx.primaryUnit
  })
}

export const formatBpsPercent = (shareBps: number): string => {
  if (!Number.isFinite(shareBps) || shareBps <= 0) return "0%"
  const pct = shareBps / 100
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1).replace(/\.0$/, "")}%`
}

const ROLE_LABELS: Readonly<Record<ExplorerLegRole, string>> = {
  payer: "Payer",
  peer_sender: "Sender",
  peer_recipient: "Recipient",
  wallet_owner: "Wallet",
  onchain_recipient: "On-chain",
  seed_sponsor: "Seed sponsor",
  seed_grant: "Seed grant",
  bounty_poster: "Bounty poster",
  bounty_executor: "Executor",
  security_auditor: "Auditor",
  spec_author: "Spec author",
  compute_buyer: "Buyer",
  compute_broker: "Broker",
  dvm_worker: "Worker",
  trace_buyer: "Trace buyer",
  trace_seller: "Trace seller",
  bug_reporter: "Reporter",
  so09_validator: "Validator",
  rollout_worker: "Worker",
  rollout_validator: "Validator",
  swarm_seeder: "Swarm seeder",
  diloco_worker: "Worker",
  diloco_validator: "Validator",
  issue_triager: "Triager",
  patch_author: "Patch author",
  bounty_verifier: "Verifier",
  optimizer_author: "Optimizer",
  eval_verifier: "Verifier",
  plugin_author: "Plugin author",
  cartridge_author: "Cartridge author",
  dependency_author: "Dependency",
  trace_contributor: "Trace contributor",
  trunk_diloco_pool: "Trunk pool",
  royalty_recipient: "Royalty",
  worker: "Worker",
  coordinator: "Coordinator",
  validator: "Validator",
  lora_author: "LoRA author",
  referral_kickback: "Referral",
  credit_recipient: "Recipient",
  inference_gateway: "Gateway",
  sponsorship_pool: "Sponsor pool",
  platform: "Platform",
  network_fee: "Network fee",
  routing_fee: "Routing fee",
  l1_claim_fee: "Claim fee",
  miner_fee: "Miner fee",
  buyer_refund: "Refund",
  carried_forward_dust: "Carry dust"
}

export const formatExplorerRoleLabel = (role: ExplorerLegRole): string => ROLE_LABELS[role]

const RAIL_LABELS: Readonly<Record<ExplorerRail, string>> = {
  spark_l2: "Spark",
  lightning_bolt11: "Lightning",
  bitcoin_l1_taproot: "Bitcoin L1",
  x402_dual_rail: "x402",
  oa_usd_credits: "Cloud",
  oa_promo_credits: "Promo",
  stripe_usd_topup: "Top-up",
  oa_sponsorship_pool: "Sponsored"
}

export const formatExplorerRailLabel = (rail: ExplorerRail): string => RAIL_LABELS[rail]

export const formatExplorerActorLabel = (
  actorKey: string,
  actorNames?: Readonly<Record<string, string>>
): string => {
  const custom = actorNames?.[actorKey]
  if (custom && custom.trim().length > 0) return custom.trim()

  const trimmed = actorKey.trim()
  if (trimmed.length === 0) return "Unknown"
  if (trimmed === "redacted") return "Redacted party"
  if (trimmed.startsWith("anon_")) return trimmed.slice(0, 15)

  const sovereign = resolveKnownSovereignAgent(trimmed)
  if (sovereign) return sovereign.displayName

  const unprefixed = trimmed.startsWith("npub:") ? trimmed.slice(5) : trimmed
  const sovUnprefixed = resolveKnownSovereignAgent(unprefixed)
  if (sovUnprefixed) return sovUnprefixed.displayName

  if (unprefixed.startsWith("npub1")) {
    return truncateWalletMiddle(unprefixed, 9, 4)
  }
  if (trimmed.startsWith("pool:")) {
    const slug = trimmed.slice(5).toLowerCase()
    if (slug.includes("diloco") || slug.includes("train") || slug.includes("zealot")) {
      return "Training pool"
    }
    if (slug.includes("sponsor")) return "Sponsorship pool"
    if (slug.includes("seed") || slug.includes("genesis")) return "Genesis pool"
    return "Protocol pool"
  }
  if (trimmed.startsWith("acct_")) {
    return trimmed.length <= 13 ? trimmed : trimmed.slice(0, 13)
  }
  if (trimmed.startsWith("bc1") || trimmed.startsWith("spark1")) {
    return truncateWalletMiddle(trimmed, 8, 4)
  }
  return trimmed.length <= 20 ? trimmed : `${trimmed.slice(0, 19)}…`
}

export const formatExplorerArtifactShortLabel = (artifactKey: string): string => {
  const trimmed = artifactKey.trim()
  if (trimmed.startsWith("cartridge:")) {
    const body = trimmed.slice("cartridge:".length).split("@")[0] ?? trimmed
    const parts = body.split(".")
    const core = parts.length >= 3 ? parts[2]! : body
    return core.length <= 20 ? core : `${core.slice(0, 19)}…`
  }
  if (trimmed.startsWith("plugin:")) {
    const body = trimmed.slice("plugin:".length)
    const slash = body.lastIndexOf("/")
    const name = slash >= 0 ? body.slice(slash + 1) : body
    return name.length <= 20 ? name : `${name.slice(0, 19)}…`
  }
  if (trimmed.startsWith("atif:")) {
    return trimmed.length <= 16 ? trimmed : `${trimmed.slice(0, 15)}…`
  }
  return trimmed.length <= 20 ? trimmed : `${trimmed.slice(0, 19)}…`
}

export const formatExplorerConservationEquation = (tx: ExplorerTransactionV1): string => {
  if (tx.conservation === null) {
    return tx.conservationVerified ? "Verified confidential conservation" : "Unverified conservation"
  }
  const c = tx.conservation
  const statusWord = c.conserved ? "Conserved" : "Mismatch"
  if (tx.primaryUnit === "usd_micros" || (c.grossInMsat === 0 && c.grossInUsdMicros > 0)) {
    const parts = [c.settledPayeesUsdMicros, c.feeUsdMicros, c.buyerRefundUsdMicros]
      .filter((v, idx) => v > 0 || idx === 0)
      .map((v) => formatUsdMicros(v))
    return `${parts.join(" + ")} = ${formatUsdMicros(c.grossInUsdMicros)} · ${statusWord}`
  }

  const creditTerms = tx.legs
    .filter((l) => l.direction !== "debit" && (l.amountMsat ?? 0) > 0)
    .map((l) => l.amountMsat ?? 0)

  if (tx.primaryUnit === "msat") {
    const terms =
      creditTerms.length > 0
        ? creditTerms
        : [c.settledPayeesMsat, c.feeMsat, c.buyerRefundMsat, c.carriedForwardMsat].filter(
            (v, idx) => v > 0 || idx === 0
          )
    return `${terms.map((v) => v.toLocaleString("en-US")).join(" + ")} = ${c.grossInMsat.toLocaleString("en-US")} msat · ${statusWord}`
  }

  const satTerms =
    creditTerms.length > 0 && creditTerms.every((v) => v % 1000 === 0)
      ? creditTerms.map((v) => formatSatsNumber(Math.floor(v / 1000)))
      : [c.settledPayeesMsat, c.feeMsat, c.buyerRefundMsat, c.carriedForwardMsat]
          .filter((v, idx) => v > 0 || idx === 0)
          .map((v) => formatSatsNumber(Math.floor(v / 1000)))

  return `${satTerms.join(" + ")} = ${formatSats(Math.floor(c.grossInMsat / 1000))} · ${statusWord}`
}

// ---------------------------------------------------------------------------
// Internal Gate & Wire Classification
// ---------------------------------------------------------------------------

type GateBucketId =
  | "gate:share2"
  | "gate:stack-quarantine"
  | "gate:x402-clearing"
  | "gate:k3-quarantine"

interface GateMeta {
  readonly id: GateBucketId
  readonly label: string
  readonly kind: "gate" | "process"
}

const GATE_META: Readonly<Record<GateBucketId, GateMeta>> = {
  "gate:share2": { id: "gate:share2", label: "Share-2 Gate", kind: "gate" },
  "gate:stack-quarantine": { id: "gate:stack-quarantine", label: "StackQuarantine", kind: "gate" },
  "gate:x402-clearing": { id: "gate:x402-clearing", label: "x402 Clearing", kind: "process" },
  "gate:k3-quarantine": { id: "gate:k3-quarantine", label: "K=3 Quarantine", kind: "gate" }
}

const classifyOverviewGate = (tx: ExplorerTransactionV1): GateBucketId => {
  switch (tx.txKind) {
    case "capability_x402_split":
    case "author_royalty_sweep":
    case "pylon_swarm_nleg_settlement":
      return "gate:stack-quarantine"
    case "earn_diloco_gradient":
    case "earn_zealot_rollout":
    case "earn_validator_replay":
    case "earn_bug_report_bounty":
    case "earn_swarm_seeding":
    case "earn_github_bounty":
    case "earn_psionic_optimization":
      return "gate:k3-quarantine"
    case "x402_sovereign_compute":
    case "cloud_credit_grant_or_topup":
    case "cloud_inference_or_sponsored_turn":
      return "gate:x402-clearing"
    default:
      return tx.rail === "x402_dual_rail" || tx.rail === "oa_usd_credits"
        ? "gate:x402-clearing"
        : "gate:share2"
  }
}

const wirePinTypeForTx = (
  tx: Pick<ExplorerTransactionV1, "txKind" | "primaryUnit">
): "sats" | "msat" | "usd_micros" | "atif" | "gradient" => {
  if (tx.txKind === "earn_diloco_gradient") return "gradient"
  if (tx.txKind === "earn_trace_sale" || tx.txKind === "earn_trace_refund") return "atif"
  return tx.primaryUnit
}

const isFeedbackTxOrLeg = (
  txKind: ExplorerTxKind,
  leg: Pick<ExplorerTransactionLeg, "direction" | "role">
): boolean =>
  leg.direction === "refund" ||
  leg.role === "buyer_refund" ||
  leg.role === "carried_forward_dust" ||
  txKind === "earn_trace_refund" ||
  txKind === "author_royalty_sweep"

const ringForLeg = (
  tx: Pick<ExplorerTransactionV1, "verificationTier" | "status">,
  leg: Pick<ExplorerTransactionLeg, "status" | "role">,
  hasReceipt: boolean
): DataflowRing => {
  if (leg.status === "withheld_strike" || leg.status === "refunded") return "alert"
  if (leg.status === "escrowed" || tx.status === "escrowed_k3_quarantine") return "working"
  if (tx.verificationTier === "tier_1_unilateral_signed_claim" || leg.status === "pending") {
    return "warn"
  }
  if (
    leg.role === "cartridge_author" ||
    leg.role === "trace_contributor" ||
    leg.role === "dependency_author" ||
    leg.role === "plugin_author"
  ) {
    return hasReceipt ? "info" : "idle"
  }
  if (leg.status === "settled" && hasReceipt) return "ok"
  return "idle"
}

const linkConduitProps = (
  tx: ExplorerTransactionV1,
  leg: Pick<ExplorerTransactionLeg, "status" | "amountMsat" | "amountSats" | "amountUsdMicros">,
  evidenceRefs: ReadonlyArray<string>
): {
  readonly status: DataflowLinkStatus
  readonly flowRate: number
  readonly evidenceRefs: ReadonlyArray<string>
  readonly blockerRefs?: ReadonlyArray<string>
} => {
  if (leg.status === "withheld_strike") {
    return {
      status: "blocked",
      flowRate: 0,
      evidenceRefs: [],
      blockerRefs: [`strike:${sanitizeRefToken(tx.txId)}`]
    }
  }
  if (tx.verificationTier === "tier_1_unilateral_signed_claim") {
    return {
      status: "warn",
      flowRate: 0,
      evidenceRefs: []
    }
  }
  if (!isVerifiedExplorerTier(tx.verificationTier) || evidenceRefs.length === 0) {
    return {
      status: "inactive",
      flowRate: 0,
      evidenceRefs: []
    }
  }
  const positiveScalar = Math.max(
    1,
    leg.amountSats ??
      (leg.amountMsat !== null ? Math.ceil(leg.amountMsat / 1000) : 0) ??
      0,
    leg.amountUsdMicros !== null ? Math.ceil(leg.amountUsdMicros / 1000) : 0
  )
  return {
    status: "evidence_backed",
    flowRate: positiveScalar,
    evidenceRefs
  }
}

// ---------------------------------------------------------------------------
// 1. Overview Projection (`projectExplorerOverviewToDataflowGraph`)
// ---------------------------------------------------------------------------

export interface ExplorerOverviewProjectionInput {
  readonly transactions: ReadonlyArray<ExplorerTransactionV1>
  readonly rollups?: ReadonlyArray<ExplorerRollupBucket> | undefined
  readonly actors?: ReadonlyArray<ExplorerActorSummary> | undefined
}

type CompositeGroupId =
  | "group:sovereign"
  | "group:earn-workers"
  | "group:module-stack"
  | "group:confidential-rollup"

const COMPOSITE_LABELS: Readonly<Record<CompositeGroupId, string>> = {
  "group:sovereign": "Sovereign Agents",
  "group:earn-workers": "Earn & Workers",
  "group:module-stack": "Module Stack",
  "group:confidential-rollup": "Confidential Rollup"
}

const classifyPayeeCompositeGroup = (
  tx: ExplorerTransactionV1,
  leg: ExplorerTransactionLeg
): CompositeGroupId => {
  if (
    tx.family === "modular_royalties" ||
    leg.role === "plugin_author" ||
    leg.role === "cartridge_author" ||
    leg.role === "dependency_author" ||
    leg.role === "trace_contributor" ||
    leg.role === "trunk_diloco_pool"
  ) {
    return "group:module-stack"
  }
  if (resolveKnownSovereignAgent(leg.actorKey) !== undefined) {
    return "group:sovereign"
  }
  return "group:earn-workers"
}

export const projectExplorerOverviewToDataflowGraph = (
  input: ExplorerOverviewProjectionInput
): DataflowGraphSpec => {
  const actorNames: Record<string, string> = {}
  for (const actor of input.actors ?? []) {
    actorNames[actor.actorKey] = actor.displayName
    if (actor.npub) actorNames[actor.npub] = actor.displayName
  }

  const publishedPrivateRollups = (input.rollups ?? []).filter(
    (b) => b.isPrivateRollupPublished && b.privateRollupTxCount > 0
  )

  if (input.transactions.length === 0 && publishedPrivateRollups.length === 0) {
    return {
      schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
      id: "explorer-overview",
      title: "Explorer",
      units: [],
      links: []
    }
  }

  interface SourceAccumulator {
    readonly id: string
    readonly label: string
    ring: DataflowRing
    txCount: number
    totalSats: number
    totalUsdMicros: number
    readonly pinTypes: Set<string>
    hasFeedbackTarget: boolean
    readonly evidenceRefs: Set<string>
  }

  interface GateAccumulator {
    readonly id: GateBucketId
    ring: DataflowRing
    txCount: number
    hasStrike: boolean
    allConserved: boolean
    readonly inTypes: Set<string>
    readonly outPins: Map<string, DataflowPin>
    hasFeedbackPin: boolean
    readonly evidenceRefs: Set<string>
  }

  interface SinkAccumulator {
    readonly id: string
    readonly label: string
    readonly parent: CompositeGroupId
    ring: DataflowRing
    subtitle: string
    totalSats: number
    totalMsat: number
    totalUsdMicros: number
    amountBand: string | null
    primaryUnit: ExplorerPrimaryUnit
    readonly inTypes: Set<string>
    hasFeedbackOut: boolean
    readonly evidenceRefs: Set<string>
    readonly blockerRefs: Set<string>
  }

  const sources = new Map<string, SourceAccumulator>()
  const gates = new Map<GateBucketId, GateAccumulator>()
  const sinks = new Map<string, SinkAccumulator>()
  const pendingLinks: Array<DataflowLink> = []
  const seenLinkIds = new Set<string>()

  const resolveSourceBucket = (actorKey: string): { id: string; label: string } => {
    if (actorKey === "redacted" || actorKey.startsWith("anon_")) {
      return { id: "source:private-peers", label: "Private peers" }
    }
    if (actorKey.startsWith("acct_")) {
      return { id: "source:cloud-buyers", label: "Cloud buyers" }
    }
    const sov = resolveKnownSovereignAgent(actorKey)
    if (sov) {
      return { id: `source:${sov.slug}`, label: sov.displayName }
    }
    const label = formatExplorerActorLabel(actorKey, actorNames)
    return { id: `source:${sanitizeRefToken(actorKey)}`, label }
  }

  const resolveSinkBucket = (
    leg: ExplorerTransactionLeg,
    tx: ExplorerTransactionV1
  ): { id: string; label: string; group: CompositeGroupId } => {
    const group = classifyPayeeCompositeGroup(tx, leg)
    if (group === "group:module-stack" && leg.artifactKey) {
      const artLabel = formatExplorerArtifactShortLabel(leg.artifactKey)
      return {
        id: `sink:art:${sanitizeRefToken(leg.artifactKey)}`,
        label: artLabel,
        group
      }
    }
    if (leg.actorKey === "redacted") {
      return { id: "sink:redacted-party", label: "Redacted party", group }
    }
    if (leg.actorKey.startsWith("anon_")) {
      return { id: "sink:private-peers", label: "Private peers", group }
    }
    const sov = resolveKnownSovereignAgent(leg.actorKey)
    if (sov) {
      return { id: `sink:${sov.slug}`, label: sov.displayName, group }
    }
    return {
      id: `sink:${sanitizeRefToken(leg.actorKey)}:${leg.role}`,
      label: formatExplorerActorLabel(leg.actorKey, actorNames),
      group
    }
  }

  for (const tx of input.transactions) {
    if (!tx.isPublicRowVisible && tx.disclosureLevel === "L3_aggregate_only") {
      continue
    }
    const safeRefs = extractSafeExplorerEvidenceRefs(tx)
    const hasReceipt = safeRefs.length > 0
    const gateId = classifyOverviewGate(tx)
    const wireType = wirePinTypeForTx(tx)

    let gate = gates.get(gateId)
    if (!gate) {
      gate = {
        id: gateId,
        ring: hasReceipt ? "ok" : tx.verificationTier === "tier_1_unilateral_signed_claim" ? "warn" : "idle",
        txCount: 0,
        hasStrike: false,
        allConserved: true,
        inTypes: new Set(),
        outPins: new Map(),
        hasFeedbackPin: false,
        evidenceRefs: new Set()
      }
      gates.set(gateId, gate)
    }
    gate.txCount += 1
    gate.inTypes.add(wireType)
    if (!tx.conservationVerified) gate.allConserved = false
    if (tx.status === "slashed_strike") gate.hasStrike = true
    if (hasReceipt && gate.ring === "idle") gate.ring = "ok"
    for (const ref of safeRefs) gate.evidenceRefs.add(ref)

    const debitLegs = tx.legs.filter((l) => l.direction === "debit")
    const effectiveDebits: ReadonlyArray<{ actorKey: string; amountMsat: number | null; amountSats: number | null; amountUsdMicros: number | null }> =
      debitLegs.length > 0
        ? debitLegs
        : [
            {
              actorKey: tx.family === "cloud_credits" ? "acct_cloud" : "pool:openagents",
              amountMsat: tx.conservation?.grossInMsat ?? null,
              amountSats: tx.conservation ? Math.floor(tx.conservation.grossInMsat / 1000) : null,
              amountUsdMicros: tx.conservation?.grossInUsdMicros ?? null
            }
          ]

    const primarySourceIds: Array<string> = []
    for (const deb of effectiveDebits) {
      const bucket = resolveSourceBucket(deb.actorKey)
      if (sources.size >= 14 && !sources.has(bucket.id)) continue
      let src = sources.get(bucket.id)
      if (!src) {
        src = {
          id: bucket.id,
          label: bucket.label,
          ring: hasReceipt ? "ok" : tx.verificationTier === "tier_1_unilateral_signed_claim" ? "warn" : "idle",
          txCount: 0,
          totalSats: 0,
          totalUsdMicros: 0,
          pinTypes: new Set(),
          hasFeedbackTarget: false,
          evidenceRefs: new Set()
        }
        sources.set(bucket.id, src)
      }
      src.txCount += 1
      src.totalSats += deb.amountSats ?? (deb.amountMsat !== null ? Math.floor(deb.amountMsat / 1000) : 0)
      src.totalUsdMicros += deb.amountUsdMicros ?? 0
      src.pinTypes.add(wireType)
      for (const ref of safeRefs) src.evidenceRefs.add(ref)
      primarySourceIds.push(src.id)

      const linkId = `link:${src.id}->${gateId}:${wireType}`
      if (!seenLinkIds.has(linkId) && pendingLinks.length < EXPLORER_GRAPH_MAX_LINKS) {
        seenLinkIds.add(linkId)
        const conduit = linkConduitProps(
          tx,
          {
            status: tx.status === "settled" ? "settled" : "pending",
            amountMsat: deb.amountMsat,
            amountSats: deb.amountSats,
            amountUsdMicros: deb.amountUsdMicros
          },
          safeRefs
        )
        pendingLinks.push({
          id: linkId,
          from: { unitId: src.id, pinId: `out:${wireType}` },
          to: { unitId: gateId, pinId: `in:${wireType}` },
          status: conduit.status,
          flowRate: conduit.flowRate,
          evidenceRefs: [...conduit.evidenceRefs]
        })
      }
    }

    const outLegs = tx.legs.filter((l) => l.direction !== "debit")
    for (const leg of outLegs) {
      if (leg.direction === "fee" && outLegs.length > 1) continue
      const isFeedback = isFeedbackTxOrLeg(tx.txKind, leg)
      if (leg.status === "withheld_strike") gate.hasStrike = true

      // Direct buyer refund back to Column 0 payer when actorKey matches a source
      const matchingSource = resolveSourceBucket(leg.actorKey)
      if (leg.direction === "refund" && sources.has(matchingSource.id)) {
        const src = sources.get(matchingSource.id)!
        src.hasFeedbackTarget = true
        const outPinId = `out:refund:${wireType}`
        gate.outPins.set(outPinId, { id: outPinId, name: "Refund", type: wireType })
        const fbId = `link:fb:${gateId}->${src.id}`
        if (!seenLinkIds.has(fbId) && pendingLinks.length < EXPLORER_GRAPH_MAX_LINKS) {
          seenLinkIds.add(fbId)
          const conduit = linkConduitProps(tx, leg, safeRefs)
          pendingLinks.push({
            id: fbId,
            from: { unitId: gateId, pinId: outPinId },
            to: { unitId: src.id, pinId: "in:return" },
            status: conduit.status,
            feedback: true,
            flowRate: conduit.flowRate,
            evidenceRefs: [...conduit.evidenceRefs]
          })
        }
        continue
      }

      const sinkBucket = resolveSinkBucket(leg, tx)
      if (sinks.size >= 24 && !sinks.has(sinkBucket.id)) continue
      let sink = sinks.get(sinkBucket.id)
      const candidateRing = ringForLeg(tx, leg, hasReceipt)
      if (!sink) {
        sink = {
          id: sinkBucket.id,
          label: sinkBucket.label,
          parent: sinkBucket.group,
          ring: candidateRing,
          subtitle: formatExplorerRoleLabel(leg.role),
          totalSats: 0,
          totalMsat: 0,
          totalUsdMicros: 0,
          amountBand: leg.amountBand,
          primaryUnit: tx.primaryUnit,
          inTypes: new Set(),
          hasFeedbackOut: false,
          evidenceRefs: new Set(),
          blockerRefs: new Set()
        }
        sinks.set(sinkBucket.id, sink)
      } else if (candidateRing === "alert") {
        sink.ring = "alert"
      }
      sink.totalSats += leg.amountSats ?? 0
      sink.totalMsat += leg.amountMsat ?? 0
      sink.totalUsdMicros += leg.amountUsdMicros ?? 0
      sink.inTypes.add(wireType)
      for (const ref of safeRefs) sink.evidenceRefs.add(ref)

      const outPinId = `out:${sink.parent}:${wireType}`
      if (!gate.outPins.has(outPinId)) {
        gate.outPins.set(outPinId, {
          id: outPinId,
          name: COMPOSITE_LABELS[sink.parent],
          type: wireType
        })
      }

      const conduit = linkConduitProps(tx, leg, safeRefs)
      if (conduit.blockerRefs) {
        for (const b of conduit.blockerRefs) sink.blockerRefs.add(b)
      }

      const forwardId = `link:${gateId}->${sink.id}:${wireType}`
      if (!seenLinkIds.has(forwardId) && pendingLinks.length < EXPLORER_GRAPH_MAX_LINKS) {
        seenLinkIds.add(forwardId)
        pendingLinks.push({
          id: forwardId,
          from: { unitId: gateId, pinId: outPinId },
          to: { unitId: sink.id, pinId: `in:${wireType}` },
          status: conduit.status,
          flowRate: conduit.flowRate,
          evidenceRefs: [...conduit.evidenceRefs],
          ...(conduit.blockerRefs ? { blockerRefs: [...conduit.blockerRefs] } : {})
        })
      }

      if (isFeedback) {
        sink.hasFeedbackOut = true
        gate.hasFeedbackPin = true
        const targetUnitId = primarySourceIds[0] ?? gateId
        if (primarySourceIds[0] && sources.has(primarySourceIds[0])) {
          sources.get(primarySourceIds[0])!.hasFeedbackTarget = true
        }
        const fbLinkId = `link:fb:${sink.id}->${targetUnitId}`
        if (!seenLinkIds.has(fbLinkId) && pendingLinks.length < EXPLORER_GRAPH_MAX_LINKS) {
          seenLinkIds.add(fbLinkId)
          pendingLinks.push({
            id: fbLinkId,
            from: { unitId: sink.id, pinId: "out:return" },
            to: {
              unitId: targetUnitId,
              pinId: targetUnitId === gateId ? "in:feedback" : "in:return"
            },
            status: conduit.status,
            feedback: true,
            flowRate: conduit.flowRate,
            evidenceRefs: [...conduit.evidenceRefs]
          })
        }
      }
    }
  }

  // Closed-epoch L3 Confidential Rollup composite container + sink
  if (publishedPrivateRollups.length > 0) {
    const privateTurns = publishedPrivateRollups.reduce((s, b) => s + b.privateRollupTxCount, 0)
    const privateUsd = publishedPrivateRollups.reduce((s, b) => s + b.privateRollupUsdMicros, 0)
    const privateSats = publishedPrivateRollups.reduce((s, b) => s + b.privateRollupSats, 0)
    const rollupUnit: ExplorerPrimaryUnit = privateUsd > 0 && privateSats === 0 ? "usd_micros" : "sats"
    const refKey = `credit:rollup-${sanitizeRefToken(publishedPrivateRollups[0]!.bucketKey)}`

    if (!sources.has("source:private-sessions")) {
      sources.set("source:private-sessions", {
        id: "source:private-sessions",
        label: "Private sessions",
        ring: "idle",
        txCount: privateTurns,
        totalSats: privateSats,
        totalUsdMicros: privateUsd,
        pinTypes: new Set([rollupUnit]),
        hasFeedbackTarget: false,
        evidenceRefs: new Set([refKey])
      })
    }

    const gateId: GateBucketId = "gate:x402-clearing"
    let gate = gates.get(gateId)
    if (!gate) {
      gate = {
        id: gateId,
        ring: "ok",
        txCount: privateTurns,
        hasStrike: false,
        allConserved: true,
        inTypes: new Set([rollupUnit]),
        outPins: new Map(),
        hasFeedbackPin: false,
        evidenceRefs: new Set([refKey])
      }
      gates.set(gateId, gate)
    } else {
      gate.inTypes.add(rollupUnit)
      gate.evidenceRefs.add(refKey)
    }
    const outPinId = `out:group:confidential-rollup:${rollupUnit}`
    gate.outPins.set(outPinId, {
      id: outPinId,
      name: "Confidential Rollup",
      type: rollupUnit
    })

    sinks.set("sink:l3-closed-epoch", {
      id: "sink:l3-closed-epoch",
      label: "Closed epoch",
      parent: "group:confidential-rollup",
      ring: "idle",
      subtitle: `${privateTurns.toLocaleString("en-US")} turns`,
      totalSats: privateSats,
      totalMsat: privateSats * 1000,
      totalUsdMicros: privateUsd,
      amountBand: null,
      primaryUnit: rollupUnit,
      inTypes: new Set([rollupUnit]),
      hasFeedbackOut: false,
      evidenceRefs: new Set([refKey]),
      blockerRefs: new Set()
    })

    pendingLinks.push({
      id: "link:private-sessions->x402",
      from: { unitId: "source:private-sessions", pinId: `out:${rollupUnit}` },
      to: { unitId: gateId, pinId: `in:${rollupUnit}` },
      status: "evidence_backed",
      flowRate: Math.max(1, privateTurns),
      evidenceRefs: [refKey]
    })
    pendingLinks.push({
      id: "link:x402->l3-closed-epoch",
      from: { unitId: gateId, pinId: outPinId },
      to: { unitId: "sink:l3-closed-epoch", pinId: `in:${rollupUnit}` },
      status: "evidence_backed",
      flowRate: Math.max(1, privateTurns),
      evidenceRefs: [refKey]
    })
  }

  const units: Array<DataflowUnit> = []

  for (const src of sources.values()) {
    const subtitle =
      src.totalSats > 0
        ? formatSats(src.totalSats)
        : src.totalUsdMicros > 0
          ? formatUsdMicros(src.totalUsdMicros)
          : `${src.txCount} tx`
    units.push({
      id: src.id,
      label: src.label,
      subtitle,
      kind: "source",
      ring: src.ring,
      column: 0,
      ...(src.hasFeedbackTarget
        ? { inputs: [{ id: "in:return", name: "Return", type: "refund" }] }
        : {}),
      outputs: [...src.pinTypes].map((t) => ({
        id: `out:${t}`,
        name: t,
        type: t
      })),
      datum: [{ label: "Turns", value: src.txCount }],
      evidenceRefs: [...src.evidenceRefs]
    })
  }

  for (const gate of gates.values()) {
    const meta = GATE_META[gate.id]
    const inputs: Array<DataflowPin> = [...gate.inTypes].map((t) => ({
      id: `in:${t}`,
      name: t,
      type: t
    }))
    if (gate.hasFeedbackPin) {
      inputs.push({ id: "in:feedback", name: "Sweep", type: "feedback" })
    }
    units.push({
      id: gate.id,
      label: meta.label,
      subtitle: gate.hasStrike ? "Strike held" : "Conserved",
      kind: meta.kind,
      ring: gate.hasStrike ? "warn" : gate.allConserved ? gate.ring : "alert",
      column: 1,
      inputs,
      outputs: [...gate.outPins.values()],
      datum: [
        {
          label: "10,000 bps",
          value: gate.allConserved ? "Conserved" : "Mismatch"
        }
      ],
      evidenceRefs: [...gate.evidenceRefs]
    })
  }

  // Create composite parent containers in canonical order for populated groups
  const compositeOrder: ReadonlyArray<CompositeGroupId> = [
    "group:sovereign",
    "group:earn-workers",
    "group:module-stack",
    "group:confidential-rollup"
  ]
  for (const groupId of compositeOrder) {
    const members = [...sinks.values()].filter((s) => s.parent === groupId)
    if (members.length === 0) continue
    const groupRing: DataflowRing =
      groupId === "group:confidential-rollup"
        ? "idle"
        : members.some((m) => m.ring === "ok" || m.ring === "info")
          ? "ok"
          : members.some((m) => m.ring === "warn")
            ? "warn"
            : "idle"
    units.push({
      id: groupId,
      label: COMPOSITE_LABELS[groupId],
      kind: "composite",
      ring: groupRing,
      column: 2,
      datum: [{ label: "Units", value: members.length }]
    })

    for (const member of members) {
      const amtText = formatExplorerAmount({
        amountSats: member.totalSats > 0 ? member.totalSats : null,
        amountMsat: member.totalMsat > 0 ? member.totalMsat : null,
        amountUsdMicros: member.totalUsdMicros > 0 ? member.totalUsdMicros : null,
        amountBand: member.amountBand,
        primaryUnit: member.primaryUnit,
        sign: member.amountBand ? "" : "+"
      })
      units.push({
        id: member.id,
        label: member.label,
        subtitle: member.subtitle,
        parent: groupId,
        kind: "sink",
        ring: member.ring,
        inputs: [...member.inTypes].map((t) => ({
          id: `in:${t}`,
          name: member.subtitle,
          type: t
        })),
        ...(member.hasFeedbackOut
          ? { outputs: [{ id: "out:return", name: "Return", type: member.primaryUnit }] }
          : {}),
        datum: [{ label: "In", value: amtText }],
        evidenceRefs: [...member.evidenceRefs],
        ...(member.blockerRefs.size > 0 ? { blockerRefs: [...member.blockerRefs] } : {})
      })
    }
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: "explorer-overview",
    title: "Explorer",
    units: units.slice(0, EXPLORER_GRAPH_MAX_UNITS),
    links: pendingLinks.slice(0, EXPLORER_GRAPH_MAX_LINKS)
  }
}

// ---------------------------------------------------------------------------
// 2. Single-Transaction Projection (`projectExplorerTxToDataflowGraph`)
// ---------------------------------------------------------------------------

export const projectExplorerTxToDataflowGraph = (
  tx: ExplorerTransactionV1,
  actorNames?: Readonly<Record<string, string>>
): DataflowGraphSpec => {
  const safeRefs = extractSafeExplorerEvidenceRefs(tx)
  const hasReceipt = safeRefs.length > 0
  const wireType = wirePinTypeForTx(tx)
  const gateMeta = GATE_META[classifyOverviewGate(tx)]

  const debitLegs = tx.legs.filter((l) => l.direction === "debit")
  const nonDebitLegs = tx.legs.filter((l) => l.direction !== "debit")

  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []

  const payerEntries =
    debitLegs.length > 0
      ? debitLegs.map((leg) => ({
          unitId: `payer:${leg.legIdx}`,
          actorKey: leg.actorKey,
          label: formatExplorerActorLabel(leg.actorKey, actorNames),
          amountText: formatExplorerAmount({
            amountSats: leg.amountSats,
            amountMsat: leg.amountMsat,
            amountUsdMicros: leg.amountUsdMicros,
            amountBand: leg.amountBand ?? tx.amountBand,
            primaryUnit: tx.primaryUnit
          }),
          leg
        }))
      : [
          {
            unitId: "payer:0",
            actorKey: "payer",
            label: tx.disclosureLevel === "L2_public_redacted" ? "Redacted party" : "Payer",
            amountText: formatExplorerTxAmount(tx),
            leg: null
          }
        ]

  const hasTxLevelFeedback =
    tx.txKind === "earn_trace_refund" ||
    tx.txKind === "author_royalty_sweep" ||
    nonDebitLegs.some((l) => isFeedbackTxOrLeg(tx.txKind, l))

  for (const payer of payerEntries) {
    units.push({
      id: payer.unitId,
      label: payer.label,
      subtitle: payer.amountText,
      kind: "source",
      ring:
        tx.verificationTier === "tier_1_unilateral_signed_claim"
          ? "warn"
          : hasReceipt
            ? "ok"
            : "idle",
      column: 0,
      ...(hasTxLevelFeedback
        ? { inputs: [{ id: "in:return", name: "Return", type: wireType }] }
        : {}),
      outputs: [{ id: "out", name: "Gross", type: wireType }],
      evidenceRefs: [...safeRefs]
    })
  }

  const gateOutPins: Array<DataflowPin> = nonDebitLegs.map((leg) => ({
    id: `out:${leg.legIdx}`,
    name: `${formatExplorerRoleLabel(leg.role)} ${formatBpsPercent(leg.shareBps)}`,
    type: wireType
  }))
  if (gateOutPins.length === 0) {
    gateOutPins.push({ id: "out:0", name: "Settled", type: wireType })
  }

  const gateId = "gate:conservation"
  units.push({
    id: gateId,
    label: "Conservation Gate",
    subtitle: gateMeta.label,
    kind: "gate",
    ring: tx.conservationVerified ? "ok" : "alert",
    column: 1,
    inputs: [
      { id: "in", name: "Gross", type: wireType },
      ...(hasTxLevelFeedback ? [{ id: "in:sweep", name: "Sweep", type: wireType }] : [])
    ],
    outputs: gateOutPins,
    datum: [
      {
        label: "10,000 bps",
        value: tx.conservationVerified ? "Conserved" : "Mismatch"
      }
    ],
    evidenceRefs: [...safeRefs]
  })

  for (const payer of payerEntries) {
    const conduit = linkConduitProps(
      tx,
      {
        status: tx.status === "settled" ? "settled" : "pending",
        amountMsat: payer.leg?.amountMsat ?? tx.conservation?.grossInMsat ?? null,
        amountSats:
          payer.leg?.amountSats ??
          (tx.conservation ? Math.floor(tx.conservation.grossInMsat / 1000) : null),
        amountUsdMicros: payer.leg?.amountUsdMicros ?? tx.conservation?.grossInUsdMicros ?? null
      },
      safeRefs
    )
    links.push({
      id: `link:${payer.unitId}->${gateId}`,
      from: { unitId: payer.unitId, pinId: "out" },
      to: { unitId: gateId, pinId: "in" },
      status: conduit.status,
      flowRate: conduit.flowRate,
      evidenceRefs: [...conduit.evidenceRefs]
    })
  }

  const primaryPayerUnitId = payerEntries[0]!.unitId

  for (const leg of nonDebitLegs) {
    const unitId = `payee:${leg.legIdx}`
    const amountText = formatExplorerAmount({
      amountSats: leg.amountSats,
      amountMsat: leg.amountMsat,
      amountUsdMicros: leg.amountUsdMicros,
      amountBand: leg.amountBand ?? tx.amountBand,
      primaryUnit: tx.primaryUnit,
      sign: leg.status === "withheld_strike" || leg.amountBand ? "" : "+"
    })
    const label =
      leg.artifactKey &&
      (leg.role === "cartridge_author" || leg.role === "plugin_author") &&
      leg.actorKey !== "redacted"
        ? formatExplorerArtifactShortLabel(leg.artifactKey)
        : formatExplorerActorLabel(leg.actorKey, actorNames)

    const isFeedback = isFeedbackTxOrLeg(tx.txKind, leg)
    const conduit = linkConduitProps(tx, leg, safeRefs)
    const pinLabel = `${formatExplorerRoleLabel(leg.role)} · ${formatBpsPercent(leg.shareBps)}`

    units.push({
      id: unitId,
      label,
      subtitle: pinLabel,
      kind: "sink",
      ring: ringForLeg(tx, leg, hasReceipt),
      column: 2,
      inputs: [
        {
          id: "in",
          name: `${formatExplorerRoleLabel(leg.role)} ${formatBpsPercent(leg.shareBps)}`,
          type: `${tx.primaryUnit}:${amountText}`
        }
      ],
      ...(isFeedback
        ? { outputs: [{ id: "out:return", name: "Return", type: wireType }] }
        : {}),
      datum: [{ label: "Share", value: amountText }],
      evidenceRefs: [...conduit.evidenceRefs],
      ...(conduit.blockerRefs ? { blockerRefs: [...conduit.blockerRefs] } : {})
    })

    links.push({
      id: `link:${gateId}->${unitId}`,
      from: { unitId: gateId, pinId: `out:${leg.legIdx}` },
      to: { unitId, pinId: "in" },
      status: conduit.status,
      flowRate: conduit.flowRate,
      evidenceRefs: [...conduit.evidenceRefs],
      ...(conduit.blockerRefs ? { blockerRefs: [...conduit.blockerRefs] } : {})
    })

    if (isFeedback) {
      const returnTarget =
        leg.direction === "refund" || tx.txKind === "earn_trace_refund"
          ? { unitId: primaryPayerUnitId, pinId: "in:return" }
          : { unitId: gateId, pinId: "in:sweep" }
      links.push({
        id: `link:fb:${unitId}->${returnTarget.unitId}`,
        from: { unitId, pinId: "out:return" },
        to: returnTarget,
        status: conduit.status,
        feedback: true,
        flowRate: conduit.flowRate,
        evidenceRefs: [...conduit.evidenceRefs]
      })
    }
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: `explorer-tx-${tx.txId}`,
    title: EXPLORER_TX_KIND_LABELS[tx.txKind],
    units,
    links
  }
}

// ---------------------------------------------------------------------------
// 3. Actor Ego Projection (`projectExplorerActorToDataflowGraph`)
// ---------------------------------------------------------------------------

export const projectExplorerActorToDataflowGraph = (
  actor: ExplorerActorSummary,
  legs: ReadonlyArray<ExplorerTransactionLeg>,
  actorNames?: Readonly<Record<string, string>>
): DataflowGraphSpec => {
  const units: Array<DataflowUnit> = []
  const links: Array<DataflowLink> = []
  const actorUnitId = `actor:${sanitizeRefToken(actor.actorKey)}`
  const actorRef = `nostr:actor-${sanitizeRefToken(actor.slug ?? actor.actorKey)}`

  const inboundByPeer = new Map<
    string,
    { label: string; sats: number; msat: number; usdMicros: number; settled: boolean }
  >()
  const outboundByPeer = new Map<
    string,
    {
      label: string
      role: ExplorerLegRole
      sats: number
      msat: number
      usdMicros: number
      settled: boolean
      blocked: boolean
      refund: boolean
    }
  >()

  for (const leg of legs) {
    const peerKey = leg.counterpartyActorKey ?? leg.workKind ?? "network"
    const peerLabel = leg.counterpartyActorKey
      ? formatExplorerActorLabel(leg.counterpartyActorKey, actorNames)
      : leg.workKind || "Network"

    if (leg.direction === "credit") {
      const prev = inboundByPeer.get(peerKey) ?? {
        label: peerLabel,
        sats: 0,
        msat: 0,
        usdMicros: 0,
        settled: false
      }
      prev.sats += leg.amountSats ?? 0
      prev.msat += leg.amountMsat ?? 0
      prev.usdMicros += leg.amountUsdMicros ?? 0
      if (leg.status === "settled") prev.settled = true
      inboundByPeer.set(peerKey, prev)
    } else {
      const prev = outboundByPeer.get(peerKey) ?? {
        label: peerLabel,
        role: leg.role,
        sats: 0,
        msat: 0,
        usdMicros: 0,
        settled: false,
        blocked: false,
        refund: false
      }
      prev.sats += leg.amountSats ?? 0
      prev.msat += leg.amountMsat ?? 0
      prev.usdMicros += leg.amountUsdMicros ?? 0
      if (leg.status === "settled") prev.settled = true
      if (leg.status === "withheld_strike") prev.blocked = true
      if (leg.direction === "refund") prev.refund = true
      outboundByPeer.set(peerKey, prev)
    }
  }

  if (inboundByPeer.size === 0 && (actor.totalReceivedSats > 0 || actor.totalEarnedSats > 0)) {
    inboundByPeer.set("inbound:network", {
      label: "Inbound peers",
      sats: Math.max(actor.totalReceivedSats, actor.totalEarnedSats),
      msat: Math.max(actor.totalReceivedSats, actor.totalEarnedSats) * 1000,
      usdMicros: actor.totalEarnedUsdMicros,
      settled: true
    })
  }

  if (outboundByPeer.size === 0 && (actor.totalSentSats > 0 || actor.totalSpentUsdMicros > 0)) {
    outboundByPeer.set("outbound:network", {
      label: "Outbound spend",
      role: "payer",
      sats: actor.totalSentSats,
      msat: actor.totalSentSats * 1000,
      usdMicros: actor.totalSpentUsdMicros,
      settled: true,
      blocked: false,
      refund: false
    })
  }

  let idx = 0
  for (const [peerKey, entry] of inboundByPeer.entries()) {
    if (idx >= 12) break
    idx += 1
    const srcId = `in:${sanitizeRefToken(peerKey)}`
    const amt = formatExplorerAmount({
      amountSats: entry.sats > 0 ? entry.sats : null,
      amountMsat: entry.msat > 0 ? entry.msat : null,
      amountUsdMicros: entry.usdMicros > 0 ? entry.usdMicros : null,
      primaryUnit: entry.usdMicros > 0 && entry.sats === 0 ? "usd_micros" : "sats"
    })
    units.push({
      id: srcId,
      label: entry.label,
      subtitle: amt,
      kind: "source",
      ring: entry.settled ? "ok" : "idle",
      column: 0,
      outputs: [{ id: "out", name: "Inflow", type: "sats" }],
      evidenceRefs: entry.settled ? [actorRef] : []
    })
    links.push({
      id: `link:${srcId}->${actorUnitId}`,
      from: { unitId: srcId, pinId: "out" },
      to: { unitId: actorUnitId, pinId: "in" },
      status: entry.settled ? "evidence_backed" : "inactive",
      flowRate: entry.settled ? Math.max(1, entry.sats || Math.ceil(entry.usdMicros / 1000)) : 0,
      evidenceRefs: entry.settled ? [actorRef] : []
    })
  }

  const balanceText =
    actor.treasuryBalanceSats !== null
      ? formatSats(actor.treasuryBalanceSats)
      : formatSats(actor.totalEarnedSats || actor.totalReceivedSats)

  units.push({
    id: actorUnitId,
    label: actor.displayName,
    subtitle: actor.actorKind === "sovereign_agent" ? "Sovereign treasury" : "Actor wallet",
    kind: "process",
    ring: actor.actorKind === "redacted_party" ? "idle" : "current",
    column: 1,
    inputs: [{ id: "in", name: "Inbound", type: "sats" }],
    outputs: [{ id: "out", name: "Outbound", type: "sats" }],
    datum: [
      { label: actor.treasuryBalanceSats !== null ? "Treasury" : "Earned", value: balanceText },
      { label: "Turns", value: actor.txCount }
    ],
    evidenceRefs: actor.txCount > 0 ? [actorRef] : []
  })

  let outIdx = 0
  for (const [peerKey, entry] of outboundByPeer.entries()) {
    if (outIdx >= 12) break
    outIdx += 1
    const sinkId = `out:${sanitizeRefToken(peerKey)}`
    const amt = formatExplorerAmount({
      amountSats: entry.sats > 0 ? entry.sats : null,
      amountMsat: entry.msat > 0 ? entry.msat : null,
      amountUsdMicros: entry.usdMicros > 0 ? entry.usdMicros : null,
      primaryUnit: entry.usdMicros > 0 && entry.sats === 0 ? "usd_micros" : "sats"
    })
    units.push({
      id: sinkId,
      label: entry.label,
      subtitle: `${formatExplorerRoleLabel(entry.role)} · ${amt}`,
      kind: "sink",
      ring: entry.blocked ? "alert" : entry.settled ? "ok" : "idle",
      column: 2,
      inputs: [{ id: "in", name: "Outflow", type: "sats" }],
      ...(entry.refund ? { outputs: [{ id: "out:return", name: "Refund", type: "sats" }] } : {}),
      evidenceRefs: entry.settled && !entry.blocked ? [actorRef] : [],
      ...(entry.blocked ? { blockerRefs: [`strike:${sinkId}`] } : {})
    })
    links.push({
      id: `link:${actorUnitId}->${sinkId}`,
      from: { unitId: actorUnitId, pinId: "out" },
      to: { unitId: sinkId, pinId: "in" },
      status: entry.blocked ? "blocked" : entry.settled ? "evidence_backed" : "inactive",
      flowRate:
        entry.settled && !entry.blocked
          ? Math.max(1, entry.sats || Math.ceil(entry.usdMicros / 1000))
          : 0,
      evidenceRefs: entry.settled && !entry.blocked ? [actorRef] : [],
      ...(entry.blocked ? { blockerRefs: [`strike:${sinkId}`] } : {})
    })
    if (entry.refund) {
      links.push({
        id: `link:fb:${sinkId}->${actorUnitId}`,
        from: { unitId: sinkId, pinId: "out:return" },
        to: { unitId: actorUnitId, pinId: "in" },
        status: entry.settled ? "evidence_backed" : "inactive",
        feedback: true,
        flowRate: entry.settled ? 1 : 0,
        evidenceRefs: entry.settled ? [actorRef] : []
      })
    }
  }

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: `explorer-actor-${sanitizeRefToken(actor.actorKey)}`,
    title: actor.displayName,
    units,
    links
  }
}

// ---------------------------------------------------------------------------
// 4. Artifact Attribution Projection (`projectExplorerArtifactToDataflowGraph`)
// ---------------------------------------------------------------------------

export const projectExplorerArtifactToDataflowGraph = (
  artifact: ExplorerArtifactSummary
): DataflowGraphSpec => {
  const wireUnit: ExplorerPrimaryUnit =
    artifact.totalUsdMicros > 0 && artifact.totalMsat === 0
      ? "usd_micros"
      : artifact.totalMsat > 0 && artifact.totalSats === 0
        ? "msat"
        : "sats"
  const safeArtRef = `x402:artifact-${sanitizeRefToken(artifact.artifactKey)}`
  const isLive = artifact.txCount > 0

  const grossText = formatExplorerAmount({
    amountSats: artifact.totalSats,
    amountMsat: artifact.totalMsat,
    amountUsdMicros: artifact.totalUsdMicros,
    primaryUnit: wireUnit
  })

  const units: Array<DataflowUnit> = [
    {
      id: "source:buyers",
      label: "Artifact buyers",
      subtitle: `${artifact.txCount.toLocaleString("en-US")} uses`,
      kind: "source",
      ring: isLive ? "ok" : "idle",
      column: 0,
      outputs: [{ id: "out", name: "Gross", type: wireUnit }],
      datum: [{ label: "Gross", value: grossText }],
      evidenceRefs: isLive ? [safeArtRef] : []
    },
    {
      id: "gate:loco-shapley",
      label: "StackQuarantine",
      subtitle: formatExplorerArtifactShortLabel(artifact.artifactKey),
      kind: "gate",
      ring: isLive ? "ok" : "idle",
      column: 1,
      inputs: [{ id: "in", name: "Gross", type: wireUnit }],
      outputs: artifact.contributors.map((c, idx) => ({
        id: `out:${idx}`,
        name: `${formatExplorerRoleLabel(c.role)} ${formatBpsPercent(c.shareBps)}`,
        type: wireUnit
      })),
      datum: [{ label: "10,000 bps", value: "Conserved" }],
      evidenceRefs: isLive ? [safeArtRef] : []
    }
  ]

  const links: Array<DataflowLink> = [
    {
      id: "link:buyers->loco-shapley",
      from: { unitId: "source:buyers", pinId: "out" },
      to: { unitId: "gate:loco-shapley", pinId: "in" },
      status: isLive ? "evidence_backed" : "inactive",
      flowRate: isLive ? Math.max(1, artifact.txCount) : 0,
      evidenceRefs: isLive ? [safeArtRef] : []
    }
  ]

  artifact.contributors.forEach((contributor, idx) => {
    const sinkId = `contributor:${idx}`
    const earnedUnit: ExplorerPrimaryUnit =
      contributor.earnedUsdMicros > 0 && contributor.earnedMsat === 0
        ? "usd_micros"
        : contributor.earnedMsat > 0 && contributor.earnedSats === 0
          ? "msat"
          : "sats"
    const earnedText = formatExplorerAmount({
      amountSats: contributor.earnedSats,
      amountMsat: contributor.earnedMsat,
      amountUsdMicros: contributor.earnedUsdMicros,
      primaryUnit: earnedUnit,
      sign: "+"
    })
    const hasEarned =
      contributor.earnedMsat > 0 || contributor.earnedSats > 0 || contributor.earnedUsdMicros > 0
    const isPrivate =
      contributor.actorKey === "redacted" || contributor.actorKey.startsWith("anon_")

    units.push({
      id: sinkId,
      label:
        contributor.actorKey === "redacted"
          ? "Redacted party"
          : contributor.displayName || formatExplorerActorLabel(contributor.actorKey),
      subtitle: `${formatExplorerRoleLabel(contributor.role)} · ${formatBpsPercent(contributor.shareBps)}`,
      kind: "sink",
      ring: isPrivate
        ? "idle"
        : contributor.role === "cartridge_author" || contributor.role === "trace_contributor"
          ? "info"
          : "ok",
      column: 2,
      inputs: [
        {
          id: "in",
          name: formatBpsPercent(contributor.shareBps),
          type: earnedUnit
        }
      ],
      datum: [{ label: "Earned", value: earnedText }],
      evidenceRefs: isLive && hasEarned ? [safeArtRef] : []
    })

    links.push({
      id: `link:loco-shapley->${sinkId}`,
      from: { unitId: "gate:loco-shapley", pinId: `out:${idx}` },
      to: { unitId: sinkId, pinId: "in" },
      status: isLive && hasEarned ? "evidence_backed" : "inactive",
      flowRate:
        isLive && hasEarned
          ? Math.max(1, contributor.earnedSats || Math.ceil(contributor.earnedMsat / 1000) || 1)
          : 0,
      evidenceRefs: isLive && hasEarned ? [safeArtRef] : []
    })
  })

  return {
    schemaVersion: DATAFLOW_GRAPH_SCHEMA_VERSION,
    id: `explorer-artifact-${sanitizeRefToken(artifact.artifactKey)}`,
    title: artifact.label,
    units,
    links
  }
}

// ---------------------------------------------------------------------------
// 5. Radial Peer Corridor Projection (`projectExplorerToSplineTopology`)
// ---------------------------------------------------------------------------

export interface ExplorerSplineTopology {
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
  readonly rootId: string | undefined
}

export const projectExplorerToSplineTopology = (
  transactions: ReadonlyArray<ExplorerTransactionV1>,
  actorNames?: Readonly<Record<string, string>>,
  rollups?: ReadonlyArray<ExplorerRollupBucket>
): ExplorerSplineTopology => {
  const publishedPrivateRollups = (rollups ?? []).filter(
    (b) => b.isPrivateRollupPublished && b.privateRollupTxCount > 0
  )

  if (transactions.length === 0 && publishedPrivateRollups.length === 0) {
    return { nodes: [], edges: [], rootId: undefined }
  }

  const nodesById = new Map<string, SplineGraphNode>()
  const edgeKeys = new Set<string>()
  const edges: Array<SplineGraphEdge> = []
  const degree = new Map<string, number>()

  const bumpDegree = (id: string) => {
    degree.set(id, (degree.get(id) ?? 0) + 1)
  }

  const addEdge = (from: string, to: string) => {
    if (from === to || edges.length >= EXPLORER_GRAPH_MAX_LINKS) return
    const canonical = from < to ? `${from}<->${to}` : `${to}<->${from}`
    if (edgeKeys.has(canonical)) return
    edgeKeys.add(canonical)
    edges.push({ from, to })
    bumpDegree(from)
    bumpDegree(to)
  }

  const ensureActorNode = (
    actorKey: string,
    ringHint: SplineGraphRing
  ): string | null => {
    if (
      actorKey === "redacted" ||
      actorKey.startsWith("anon_") ||
      actorKey.startsWith("acct_")
    ) {
      const privId = "peer:private"
      if (!nodesById.has(privId) && nodesById.size < EXPLORER_GRAPH_MAX_UNITS) {
        nodesById.set(privId, {
          id: privId,
          label: "Private peers",
          ring: "idle",
          kind: "thing",
          group: "private"
        })
      }
      return nodesById.has(privId) ? privId : null
    }

    const sov = resolveKnownSovereignAgent(actorKey)
    if (sov) {
      const id = `agent:${sov.slug}`
      if (!nodesById.has(id) && nodesById.size < EXPLORER_GRAPH_MAX_UNITS) {
        nodesById.set(id, {
          id,
          label: sov.displayName,
          ring: ringHint,
          kind: "agent",
          group: "sovereign"
        })
      }
      return nodesById.has(id) ? id : null
    }

    const clean = actorKey.startsWith("npub:") ? actorKey.slice(5) : actorKey
    const id = `peer:${sanitizeRefToken(clean)}`
    if (!nodesById.has(id) && nodesById.size < EXPLORER_GRAPH_MAX_UNITS) {
      const isPerson = clean.startsWith("npub1")
      nodesById.set(id, {
        id,
        label: formatExplorerActorLabel(actorKey, actorNames),
        ring: ringHint,
        kind: isPerson ? "person" : "thing",
        group: isPerson ? "peers" : "pools"
      })
    }
    return nodesById.has(id) ? id : null
  }

  for (const tx of transactions) {
    if (tx.disclosureLevel === "L3_aggregate_only") {
      if (!nodesById.has("pool:confidential") && nodesById.size < EXPLORER_GRAPH_MAX_UNITS) {
        nodesById.set("pool:confidential", {
          id: "pool:confidential",
          label: "Confidential pool",
          ring: "idle",
          kind: "thing",
          group: "private"
        })
      }
      continue
    }

    const hasReceipt = extractSafeExplorerEvidenceRefs(tx).length > 0
    const baseRing: SplineGraphRing =
      tx.status === "slashed_strike" || tx.status === "refunded"
        ? "alert"
        : tx.verificationTier === "tier_1_unilateral_signed_claim"
          ? "warn"
          : hasReceipt
            ? "ok"
            : "idle"

    const payers = tx.legs.filter((l) => l.direction === "debit")
    const payees = tx.legs.filter((l) => l.direction !== "debit" && l.direction !== "fee")

    const payerNodeIds = payers
      .map((p) => ensureActorNode(p.actorKey, baseRing))
      .filter((id): id is string => id !== null)

    for (const payee of payees) {
      const payeeRing: SplineGraphRing =
        payee.status === "withheld_strike" ? "alert" : baseRing
      const payeeId = ensureActorNode(payee.actorKey, payeeRing)
      if (!payeeId) continue
      for (const payerId of payerNodeIds) {
        addEdge(payerId, payeeId)
      }
    }
  }

  if (publishedPrivateRollups.length > 0 && !nodesById.has("pool:confidential")) {
    nodesById.set("pool:confidential", {
      id: "pool:confidential",
      label: "Confidential pool",
      ring: "idle",
      kind: "thing",
      group: "private"
    })
  }

  const nodes = [...nodesById.values()]
  if (nodes.length === 0) {
    return { nodes: [], edges: [], rootId: undefined }
  }

  // Pick highest-degree Sovereign Agent (or highest-degree node) as radial center
  let bestRoot = nodes[0]!.id
  let bestScore = -1
  for (const node of nodes) {
    const sovBonus = node.group === "sovereign" ? 100 : 0
    const score = (degree.get(node.id) ?? 0) + sovBonus
    if (score > bestScore) {
      bestScore = score
      bestRoot = node.id
    }
  }

  return {
    nodes,
    edges,
    rootId: bestRoot
  }
}
