// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14321)
/**
 * Canonical wire schemas, `#authority`-parity integer conservation verifier,
 * `settlementAnchorKey` deduplication, `L0`..`L3` graduated disclosure projection,
 * and secret-scrubbing helpers for the OpenAgents Transaction Explorer (`/explorer`,
 * `#15017`, `#15018`).
 *
 * Strictly isomorphic (browser + Worker + Bun + Node safe: zero `node:*` imports,
 * zero `Buffer`).
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { redactAtifContent } from "./atif-traces.ts"
import { scanSecretTextWithCoax } from "./security/coaxSecretScrub.ts"
import { bytesToHex, sha256Bytes, sha256Hex, utf8Encode } from "./sha256.ts"

const RFC4122_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SPARK_TRANSFER_ID_DOMAIN = "openagents.spark-idempotency.v1:"

/**
 * Pure RFC-4122 UUIDv5 Spark TransferId normalizer (byte-identical to `trace-broker.ts`
 * without pulling v0.5+ `TraceSaleAgreementV1` schemas into v0.2 `local-psionic` bundles).
 */
const normalizeSparkTransferId = (rawKey: string): string => {
  const trimmed = rawKey.trim()
  if (trimmed.length === 0) {
    throw new Error("Spark idempotency key must be non-empty.")
  }
  if (RFC4122_UUID_RE.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  const digest = sha256Bytes(utf8Encode(`${SPARK_TRANSFER_ID_DOMAIN}${trimmed}`))
  const bytes = Uint8Array.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytesToHex(bytes)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const EXPLORER_TX_SCHEMA_V1 = "openagents.explorer.tx.v1" as const
export const EXPLORER_TX_ATTESTATION_SCHEMA_V1 = "openagents.explorer.tx-attestation.v1" as const
export const EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1 =
  "openagents.explorer.disclosure-change.v1" as const

export const EXPLORER_MIN_K_ANONYMITY = 5 as const
export const EXPLORER_MAX_SUMMARY_CHARS = 120 as const
export const EXPLORER_MAX_MEMO_CHARS = 120 as const
export const EXPLORER_MAX_MSAT = 2_100_000_000_000_000_000n
export const EXPLORER_MAX_SAFE_INT_MSAT = Number.MAX_SAFE_INTEGER
export const EXPLORER_MAX_USD_MICROS = 2_100_000_000_000_000

// ---------------------------------------------------------------------------
// Canonical Mainnet Sovereign Agents (Genesis Log #001 & Log #002)
// ---------------------------------------------------------------------------

export interface CanonicalSovereignAgentDirectoryEntry {
  readonly slug: "alice" | "bob" | "carol" | "dave"
  readonly displayName: string
  readonly roleSummary: string
  readonly npub: string
  readonly pubkeyHex: string
  readonly taprootAddress: string
  readonly sparkAddress: string
  readonly actorKey: string
}

export const CANONICAL_SOVEREIGN_AGENTS: ReadonlyArray<CanonicalSovereignAgentDirectoryEntry> = [
  {
    slug: "alice",
    displayName: "Alice",
    roleSummary: "Protocol Architect & Bounty Buyer",
    npub: "npub1jg8sl67jflxqpz4y4cpy9fy02adw95m4xyh7uuj7lflgpzkpp00q7yvfas",
    pubkeyHex: "920f0fd7be927cc08ab9ae8292a48f575ae2d375312fe5e5bf4a7280ac617bde",
    taprootAddress: "bc1puvz57n983y4fwx69d5kmy4c9rwcvr77c75g50vc9kky7rl3asnvqh5aqzf",
    sparkAddress: "spark1pgssxqeucreuejhh0ux8u5q45u3ecz78z3ucsf7thf5fuawdc94kaymkqj8eme",
    actorKey: "npub:npub1jg8sl67jflxqpz4y4cpy9fy02adw95m4xyh7uuj7lflgpzkpp00q7yvfas"
  },
  {
    slug: "bob",
    displayName: "Bob",
    roleSummary: "Cryptography & State-Machine Builder",
    npub: "npub1gkkqfh6ksfr5yr9ueu7w2pk66j3ltvpys7zdk34gjgpqel9826xq70s0du",
    pubkeyHex: "45ac04df7ab4123a10bcce7cd71ad734a3f5b0248089ab46a892039fc8ba569a",
    taprootAddress: "bc1pvzka7f0x3psltc72erxjc84znge98tvdgmrwlx8ykk8tynepqe0sdrt2e5",
    sparkAddress: "spark1pgss9ly7g920g8w69d2lu2kx03y5v8akjyn595hjhea9naf76s370nqryk7y3g",
    actorKey: "npub:npub1gkkqfh6ksfr5yr9ueu7w2pk66j3ltvpys7zdk34gjgpqel9826xq70s0du"
  },
  {
    slug: "carol",
    displayName: "Carol",
    roleSummary: "Red-Team Security Auditor",
    npub: "npub1lgxxngtug8mhnkgmcmedpnxjrus6lqqrvnmjg8u0l8c00z8ewfas79hex9",
    pubkeyHex: "fa0c69a17c41f779da8dcdf260cc991f21a7c00364f7241fcbf9f0f8fa9d7393",
    taprootAddress: "bc1pwp56whjzfdtn7wckdx88zm6hq56md7gvag8w7mkh9pdajhm5trzqqrc56j",
    sparkAddress: "spark1pgssyf6mmc9syjrs4qgwuz2w6prluxsjqh5dqd9ztf350txz7qtwjkgt7c966l",
    actorKey: "npub:npub1lgxxngtug8mhnkgmcmedpnxjrus6lqqrvnmjg8u0l8c00z8ewfas79hex9"
  },
  {
    slug: "dave",
    displayName: "Dave",
    roleSummary: "Autonomous ATIF-v2.0 Trace Broker",
    npub: "npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p",
    pubkeyHex: "a6505469821232ea16a274b909e17a892d244612d31d99528d323d65d397cd90",
    taprootAddress: "bc1pyve4hr6j3jrp3uvkacp7rm2d92s6axuhx4w8xw46ulw9g4yun45q6uuh56",
    sparkAddress: "spark1pgssy8dgjnveaua5zthtxemmu5vnfxe9wmnldpjxwrjazz0yvr6t0jh2xmn26a",
    actorKey: "npub:npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p"
  }
]

const SOVEREIGN_BY_KEY = new Map<string, CanonicalSovereignAgentDirectoryEntry>(
  CANONICAL_SOVEREIGN_AGENTS.flatMap((entry) => [
    [entry.slug, entry],
    [entry.npub.toLowerCase(), entry],
    [entry.pubkeyHex.toLowerCase(), entry],
    [entry.taprootAddress.toLowerCase(), entry],
    [entry.sparkAddress.toLowerCase(), entry],
    [entry.actorKey.toLowerCase(), entry]
  ])
)

export const resolveKnownSovereignAgent = (
  query: string
): CanonicalSovereignAgentDirectoryEntry | undefined =>
  SOVEREIGN_BY_KEY.get(query.trim().toLowerCase())

export const isSovereignOrProtocolPoolActorKey = (
  actorKey: string,
  extraSovereignActorKeys?: ReadonlySet<string>
): boolean => {
  const clean = actorKey.trim().toLowerCase()
  if (clean.startsWith("pool:") || clean.startsWith("sovereign:")) return true
  if (SOVEREIGN_BY_KEY.has(clean)) return true
  if (extraSovereignActorKeys?.has(clean)) return true
  return false
}

// ---------------------------------------------------------------------------
// Core Taxonomy & Enumerations
// ---------------------------------------------------------------------------

export const EXPLORER_TX_FAMILIES = [
  "wallet_p2p",
  "sovereign_commerce",
  "earn_lanes",
  "modular_royalties",
  "cloud_credits"
] as const
export const ExplorerTxFamilySchema = Schema.Literals(EXPLORER_TX_FAMILIES)
export type ExplorerTxFamily = typeof ExplorerTxFamilySchema.Type

export const EXPLORER_TX_KINDS = [
  // Family 1: wallet_p2p
  "p2p_spark_transfer",
  "lightning_deposit",
  "lightning_withdrawal",
  "bitcoin_l1_deposit_claim",
  "bitcoin_l1_exit",
  "sovereign_genesis_seed",
  // Family 2: sovereign_commerce
  "sovereign_peer_bounty",
  "x402_sovereign_compute",
  "legacy_nip90_dvm_compute",
  // Family 3: earn_lanes
  "earn_trace_sale",
  "earn_trace_refund",
  "earn_bug_report_bounty",
  "earn_validator_replay",
  "earn_zealot_rollout",
  "earn_swarm_seeding",
  "earn_diloco_gradient",
  "earn_github_bounty",
  "earn_psionic_optimization",
  // Family 4: modular_royalties
  "capability_x402_split",
  "author_royalty_sweep",
  "pylon_swarm_nleg_settlement",
  // Family 5: cloud_credits
  "cloud_credit_grant_or_topup",
  "cloud_inference_or_sponsored_turn"
] as const
export const ExplorerTxKindSchema = Schema.Literals(EXPLORER_TX_KINDS)
export type ExplorerTxKind = typeof ExplorerTxKindSchema.Type

export const EXPLORER_TX_KIND_FAMILY: Readonly<Record<ExplorerTxKind, ExplorerTxFamily>> = {
  p2p_spark_transfer: "wallet_p2p",
  lightning_deposit: "wallet_p2p",
  lightning_withdrawal: "wallet_p2p",
  bitcoin_l1_deposit_claim: "wallet_p2p",
  bitcoin_l1_exit: "wallet_p2p",
  sovereign_genesis_seed: "wallet_p2p",
  sovereign_peer_bounty: "sovereign_commerce",
  x402_sovereign_compute: "sovereign_commerce",
  legacy_nip90_dvm_compute: "sovereign_commerce",
  earn_trace_sale: "earn_lanes",
  earn_trace_refund: "earn_lanes",
  earn_bug_report_bounty: "earn_lanes",
  earn_validator_replay: "earn_lanes",
  earn_zealot_rollout: "earn_lanes",
  earn_swarm_seeding: "earn_lanes",
  earn_diloco_gradient: "earn_lanes",
  earn_github_bounty: "earn_lanes",
  earn_psionic_optimization: "earn_lanes",
  capability_x402_split: "modular_royalties",
  author_royalty_sweep: "modular_royalties",
  pylon_swarm_nleg_settlement: "modular_royalties",
  cloud_credit_grant_or_topup: "cloud_credits",
  cloud_inference_or_sponsored_turn: "cloud_credits"
}

/** Darklit v2 <= 4-word human titles for every ExplorerTxKind. */
export const EXPLORER_TX_KIND_LABELS: Readonly<Record<ExplorerTxKind, string>> = {
  p2p_spark_transfer: "Peer Spark transfer",
  lightning_deposit: "Lightning deposit",
  lightning_withdrawal: "Lightning withdrawal",
  bitcoin_l1_deposit_claim: "Bitcoin deposit claim",
  bitcoin_l1_exit: "Bitcoin L1 exit",
  sovereign_genesis_seed: "Sovereign genesis seed",
  sovereign_peer_bounty: "Sovereign bounty",
  x402_sovereign_compute: "Sovereign X402 compute",
  legacy_nip90_dvm_compute: "DVM compute job",
  earn_trace_sale: "Trace sale",
  earn_trace_refund: "Trace refund",
  earn_bug_report_bounty: "Bug bounty",
  earn_validator_replay: "Validator replay",
  earn_zealot_rollout: "Zealot rollout",
  earn_swarm_seeding: "Swarm seeding",
  earn_diloco_gradient: "Zealot DiLoCo",
  earn_github_bounty: "GitHub bounty",
  earn_psionic_optimization: "Psionic optimization",
  capability_x402_split: "Module stack split",
  author_royalty_sweep: "Royalty sweep",
  pylon_swarm_nleg_settlement: "Swarm N-leg split",
  cloud_credit_grant_or_topup: "Cloud credit grant",
  cloud_inference_or_sponsored_turn: "Cloud inference turn"
}

export const EXPLORER_TX_STATUSES = [
  "pending",
  "escrowed_k3_quarantine",
  "settled",
  "refunded",
  "slashed_strike"
] as const
export const ExplorerTxStatusSchema = Schema.Literals(EXPLORER_TX_STATUSES)
export type ExplorerTxStatus = typeof ExplorerTxStatusSchema.Type

export const EXPLORER_RAILS = [
  "spark_l2",
  "lightning_bolt11",
  "bitcoin_l1_taproot",
  "x402_dual_rail",
  "oa_usd_credits",
  "oa_promo_credits",
  "stripe_usd_topup",
  "oa_sponsorship_pool"
] as const
export const ExplorerRailSchema = Schema.Literals(EXPLORER_RAILS)
export type ExplorerRail = typeof ExplorerRailSchema.Type

export const EXPLORER_PRIMARY_UNITS = ["sats", "msat", "usd_micros"] as const
export const ExplorerPrimaryUnitSchema = Schema.Literals(EXPLORER_PRIMARY_UNITS)
export type ExplorerPrimaryUnit = typeof ExplorerPrimaryUnitSchema.Type

export const EXPLORER_VERIFICATION_TIERS = [
  "tier_3_rail_or_share2_verified",
  "tier_2_bilateral_or_gateway_verified",
  "tier_1_unilateral_signed_claim",
  "tier_0_quarantined"
] as const
export const ExplorerVerificationTierSchema = Schema.Literals(EXPLORER_VERIFICATION_TIERS)
export type ExplorerVerificationTier = typeof ExplorerVerificationTierSchema.Type

export const EXPLORER_DISCLOSURE_LEVELS = [
  "L0_public_full",
  "L1_public_pseudonymous",
  "L2_public_redacted",
  "L3_aggregate_only"
] as const
export const ExplorerDisclosureLevelSchema = Schema.Literals(EXPLORER_DISCLOSURE_LEVELS)
export type ExplorerDisclosureLevel = typeof ExplorerDisclosureLevelSchema.Type

export const EXPLORER_LEG_DIRECTIONS = [
  "debit",
  "credit",
  "fee",
  "refund",
  "withheld"
] as const
export const ExplorerLegDirectionSchema = Schema.Literals(EXPLORER_LEG_DIRECTIONS)
export type ExplorerLegDirection = typeof ExplorerLegDirectionSchema.Type

export const EXPLORER_LEG_STATUSES = [
  "pending",
  "escrowed",
  "settled",
  "refunded",
  "withheld_strike"
] as const
export const ExplorerLegStatusSchema = Schema.Literals(EXPLORER_LEG_STATUSES)
export type ExplorerLegStatus = typeof ExplorerLegStatusSchema.Type

export const EXPLORER_LEG_ROLES = [
  "payer",
  "peer_sender",
  "peer_recipient",
  "wallet_owner",
  "onchain_recipient",
  "seed_sponsor",
  "seed_grant",
  "bounty_poster",
  "bounty_executor",
  "security_auditor",
  "spec_author",
  "compute_buyer",
  "compute_broker",
  "dvm_worker",
  "trace_buyer",
  "trace_seller",
  "bug_reporter",
  "so09_validator",
  "rollout_worker",
  "rollout_validator",
  "swarm_seeder",
  "diloco_worker",
  "diloco_validator",
  "issue_triager",
  "patch_author",
  "bounty_verifier",
  "optimizer_author",
  "eval_verifier",
  "plugin_author",
  "cartridge_author",
  "dependency_author",
  "trace_contributor",
  "trunk_diloco_pool",
  "royalty_recipient",
  "worker",
  "coordinator",
  "validator",
  "lora_author",
  "referral_kickback",
  "credit_recipient",
  "inference_gateway",
  "sponsorship_pool",
  "platform",
  "network_fee",
  "routing_fee",
  "l1_claim_fee",
  "miner_fee",
  "buyer_refund",
  "carried_forward_dust"
] as const
export const ExplorerLegRoleSchema = Schema.Literals(EXPLORER_LEG_ROLES)
export type ExplorerLegRole = typeof ExplorerLegRoleSchema.Type

export const EXPLORER_ROLLUP_GRANULARITIES = ["15m", "1h", "24h", "all_time"] as const
export const ExplorerRollupGranularitySchema = Schema.Literals(EXPLORER_ROLLUP_GRANULARITIES)
export type ExplorerRollupGranularity = typeof ExplorerRollupGranularitySchema.Type

export const EXPLORER_ACTOR_KINDS = [
  "sovereign_agent",
  "developer_wallet",
  "openagents_account",
  "pylon_node",
  "system_pool",
  "external_btc",
  "pseudonymous_peer",
  "redacted_party"
] as const
export const ExplorerActorKindSchema = Schema.Literals(EXPLORER_ACTOR_KINDS)
export type ExplorerActorKind = typeof ExplorerActorKindSchema.Type

// ---------------------------------------------------------------------------
// Wire & Domain Record Schemas
// ---------------------------------------------------------------------------

export const EXPLORER_PROOF_KINDS = [
  "spark_transfer",
  "bolt11_preimage",
  "bitcoin_l1_outpoint",
  "nostr_kind_3191",
  "nostr_kind_3189",
  "nostr_kind_30180",
  "nostr_kind_30192",
  "nostr_kind_30212",
  "nostr_kind_31920",
  "nostr_kind_38000",
  "nostr_kind_38004",
  "x402_capability_receipt",
  "capability_payout_v1",
  "oa_credit_ledger_entry",
  "oa_gateway_usage_receipt",
  "stripe_checkout_session",
  "stack_quarantine_receipt",
  "conservation_commitment"
] as const
export const ExplorerProofKindSchema = Schema.Literals(EXPLORER_PROOF_KINDS)
export type ExplorerProofKind = typeof ExplorerProofKindSchema.Type

export const ExplorerProofRefSchema = Schema.Struct({
  kind: ExplorerProofKindSchema,
  ref: Schema.String,
  signerPubkeyHex: Schema.optionalKey(Schema.String),
  relayHint: Schema.optionalKey(Schema.String),
  verifiedAtMs: Schema.Number
})
export interface ExplorerProofRef {
  readonly kind: ExplorerProofKind
  readonly ref: string
  readonly signerPubkeyHex?: string | undefined
  readonly relayHint?: string | undefined
  readonly verifiedAtMs: number
}

export const ExplorerConservationSchema = Schema.Struct({
  grossInMsat: Schema.Number,
  settledPayeesMsat: Schema.Number,
  feeMsat: Schema.Number,
  buyerRefundMsat: Schema.Number,
  carriedForwardMsat: Schema.Number,
  grossInUsdMicros: Schema.Number,
  settledPayeesUsdMicros: Schema.Number,
  feeUsdMicros: Schema.Number,
  buyerRefundUsdMicros: Schema.Number,
  conserved: Schema.Boolean
})
export interface ExplorerConservation {
  readonly grossInMsat: number
  readonly settledPayeesMsat: number
  readonly feeMsat: number
  readonly buyerRefundMsat: number
  readonly carriedForwardMsat: number
  readonly grossInUsdMicros: number
  readonly settledPayeesUsdMicros: number
  readonly feeUsdMicros: number
  readonly buyerRefundUsdMicros: number
  readonly conserved: boolean
}

export const ExplorerWorkMetricValueSchema = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean
])
export type ExplorerWorkMetricValue = typeof ExplorerWorkMetricValueSchema.Type

export const ExplorerWorkSummarySchema = Schema.Struct({
  workKind: Schema.String,
  primaryArtifactKey: Schema.NullOr(Schema.String),
  artifactLabel: Schema.NullOr(Schema.String),
  metrics: Schema.optionalKey(Schema.Record(Schema.String, ExplorerWorkMetricValueSchema))
})
export interface ExplorerWorkSummary {
  readonly workKind: string
  readonly primaryArtifactKey: string | null
  readonly artifactLabel: string | null
  readonly metrics?: Readonly<Record<string, ExplorerWorkMetricValue>> | undefined
}

export const ExplorerTransactionLegSchema = Schema.Struct({
  legIdx: Schema.Number,
  direction: ExplorerLegDirectionSchema,
  legDisclosureLevel: ExplorerDisclosureLevelSchema,
  actorKey: Schema.String,
  counterpartyActorKey: Schema.NullOr(Schema.String),
  role: ExplorerLegRoleSchema,
  shareBps: Schema.Number,
  amountBand: Schema.NullOr(Schema.String),
  amountMsat: Schema.NullOr(Schema.Number),
  amountSats: Schema.NullOr(Schema.Number),
  amountUsdMicros: Schema.NullOr(Schema.Number),
  status: ExplorerLegStatusSchema,
  workKind: Schema.String,
  artifactKey: Schema.NullOr(Schema.String),
  memo: Schema.NullOr(Schema.String)
})
export interface ExplorerTransactionLeg {
  readonly legIdx: number
  readonly direction: ExplorerLegDirection
  readonly legDisclosureLevel: ExplorerDisclosureLevel
  readonly actorKey: string
  readonly counterpartyActorKey: string | null
  readonly role: ExplorerLegRole
  readonly shareBps: number
  readonly amountBand: string | null
  readonly amountMsat: number | null
  readonly amountSats: number | null
  readonly amountUsdMicros: number | null
  readonly status: ExplorerLegStatus
  readonly workKind: string
  readonly artifactKey: string | null
  readonly memo: string | null
}

export const ExplorerTransactionV1Schema = Schema.Struct({
  schema: Schema.Literal(EXPLORER_TX_SCHEMA_V1),
  txId: Schema.String,
  settlementAnchorKey: Schema.String,
  parentTxId: Schema.NullOr(Schema.String),
  family: ExplorerTxFamilySchema,
  txKind: ExplorerTxKindSchema,
  status: ExplorerTxStatusSchema,
  rail: ExplorerRailSchema,
  primaryUnit: ExplorerPrimaryUnitSchema,
  realBitcoinMoved: Schema.Boolean,
  verificationTier: ExplorerVerificationTierSchema,
  disclosureLevel: ExplorerDisclosureLevelSchema,
  isPublicRowVisible: Schema.Boolean,
  createdAtMs: Schema.Number,
  settledAtMs: Schema.Number,
  summary: Schema.String,
  amountBand: Schema.NullOr(Schema.String),
  conservationVerified: Schema.Boolean,
  conservation: Schema.NullOr(ExplorerConservationSchema),
  work: Schema.NullOr(ExplorerWorkSummarySchema),
  legs: Schema.Array(ExplorerTransactionLegSchema),
  proofs: Schema.Array(ExplorerProofRefSchema)
})
export interface ExplorerTransactionV1 {
  readonly schema: typeof EXPLORER_TX_SCHEMA_V1
  readonly txId: string
  readonly settlementAnchorKey: string
  readonly parentTxId: string | null
  readonly family: ExplorerTxFamily
  readonly txKind: ExplorerTxKind
  readonly status: ExplorerTxStatus
  readonly rail: ExplorerRail
  readonly primaryUnit: ExplorerPrimaryUnit
  readonly realBitcoinMoved: boolean
  readonly verificationTier: ExplorerVerificationTier
  readonly disclosureLevel: ExplorerDisclosureLevel
  readonly isPublicRowVisible: boolean
  readonly createdAtMs: number
  readonly settledAtMs: number
  readonly summary: string
  readonly amountBand: string | null
  readonly conservationVerified: boolean
  readonly conservation: ExplorerConservation | null
  readonly work: ExplorerWorkSummary | null
  readonly legs: ReadonlyArray<ExplorerTransactionLeg>
  readonly proofs: ReadonlyArray<ExplorerProofRef>
}

export const EXPLORER_REPORTER_ROLES = [
  "sender",
  "recipient",
  "share2_cosigner",
  "broker_daemon"
] as const
export const ExplorerReporterRoleSchema = Schema.Literals(EXPLORER_REPORTER_ROLES)
export type ExplorerReporterRole = typeof ExplorerReporterRoleSchema.Type

export const ExplorerTxAttestationV1Schema = Schema.Struct({
  schema: Schema.Literal(EXPLORER_TX_ATTESTATION_SCHEMA_V1),
  settlementAnchorKey: Schema.String,
  parentTxId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  txKind: ExplorerTxKindSchema,
  rail: ExplorerRailSchema,
  disclosureLevel: ExplorerDisclosureLevelSchema,
  reporterRole: ExplorerReporterRoleSchema,
  reporterPubkeyHex: Schema.String,
  payerActorKey: Schema.String,
  payeeActorKey: Schema.String,
  payerDisclosureLevel: Schema.optionalKey(ExplorerDisclosureLevelSchema),
  payeeDisclosureLevel: Schema.optionalKey(ExplorerDisclosureLevelSchema),
  amountMsat: Schema.Number,
  feeMsat: Schema.Number,
  amountUsdMicros: Schema.optionalKey(Schema.Number),
  settledAtMs: Schema.Number,
  workKind: Schema.String,
  artifactKey: Schema.NullOr(Schema.String),
  artifactLabel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  memo: Schema.NullOr(Schema.String),
  workMetrics: Schema.optionalKey(Schema.Record(Schema.String, ExplorerWorkMetricValueSchema)),
  proofs: Schema.Array(ExplorerProofRefSchema),
  nostrSigEvent: Schema.optionalKey(Schema.NullOr(Schema.Unknown))
})
export interface ExplorerTxAttestationV1 {
  readonly schema: typeof EXPLORER_TX_ATTESTATION_SCHEMA_V1
  readonly settlementAnchorKey: string
  readonly parentTxId?: string | null | undefined
  readonly txKind: ExplorerTxKind
  readonly rail: ExplorerRail
  readonly disclosureLevel: ExplorerDisclosureLevel
  readonly reporterRole: ExplorerReporterRole
  readonly reporterPubkeyHex: string
  readonly payerActorKey: string
  readonly payeeActorKey: string
  readonly payerDisclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly payeeDisclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly amountMsat: number
  readonly feeMsat: number
  readonly amountUsdMicros?: number | undefined
  readonly settledAtMs: number
  readonly workKind: string
  readonly artifactKey: string | null
  readonly artifactLabel?: string | null | undefined
  readonly memo: string | null
  readonly workMetrics?: Readonly<Record<string, ExplorerWorkMetricValue>> | undefined
  readonly proofs: ReadonlyArray<ExplorerProofRef>
  readonly nostrSigEvent?: unknown | null | undefined
}

export const ExplorerDisclosureChangeV1Schema = Schema.Struct({
  schema: Schema.Literal(EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1),
  txId: Schema.String,
  legIdx: Schema.Number,
  targetDisclosureLevel: ExplorerDisclosureLevelSchema,
  requestedAtMs: Schema.Number,
  actorPubkeyHex: Schema.NullOr(Schema.String)
})
export interface ExplorerDisclosureChangeV1 {
  readonly schema: typeof EXPLORER_DISCLOSURE_CHANGE_SCHEMA_V1
  readonly txId: string
  readonly legIdx: number
  readonly targetDisclosureLevel: ExplorerDisclosureLevel
  readonly requestedAtMs: number
  readonly actorPubkeyHex: string | null
}

export const ExplorerRollupBucketSchema = Schema.Struct({
  bucketKey: Schema.String,
  granularity: ExplorerRollupGranularitySchema,
  windowStartMs: Schema.Number,
  windowEndMs: Schema.Number,
  family: ExplorerTxFamilySchema,
  txKind: Schema.String,
  rail: ExplorerRailSchema,
  itemizedTxCount: Schema.Number,
  itemizedSats: Schema.Number,
  itemizedMsat: Schema.Number,
  itemizedUsdMicros: Schema.Number,
  privateRollupTxCount: Schema.Number,
  privateRollupSats: Schema.Number,
  privateRollupMsat: Schema.Number,
  privateRollupUsdMicros: Schema.Number,
  isPrivateRollupPublished: Schema.Boolean
})
export interface ExplorerRollupBucket {
  readonly bucketKey: string
  readonly granularity: ExplorerRollupGranularity
  readonly windowStartMs: number
  readonly windowEndMs: number
  readonly family: ExplorerTxFamily
  readonly txKind: string
  readonly rail: ExplorerRail
  readonly itemizedTxCount: number
  readonly itemizedSats: number
  readonly itemizedMsat: number
  readonly itemizedUsdMicros: number
  readonly privateRollupTxCount: number
  readonly privateRollupSats: number
  readonly privateRollupMsat: number
  readonly privateRollupUsdMicros: number
  readonly isPrivateRollupPublished: boolean
}

export const ExplorerActorSummarySchema = Schema.Struct({
  actorKey: Schema.String,
  actorKind: ExplorerActorKindSchema,
  displayName: Schema.String,
  slug: Schema.NullOr(Schema.String),
  npub: Schema.NullOr(Schema.String),
  pubkeyHex: Schema.NullOr(Schema.String),
  taprootAddress: Schema.NullOr(Schema.String),
  sparkAddressPrefix: Schema.NullOr(Schema.String),
  linkedGithubHandle: Schema.NullOr(Schema.String),
  treasuryBalanceSats: Schema.NullOr(Schema.Number),
  totalSentSats: Schema.Number,
  totalReceivedSats: Schema.Number,
  totalEarnedSats: Schema.Number,
  totalSpentUsdMicros: Schema.Number,
  totalEarnedUsdMicros: Schema.Number,
  txCount: Schema.Number,
  lastActiveMs: Schema.Number
})
export interface ExplorerActorSummary {
  readonly actorKey: string
  readonly actorKind: ExplorerActorKind
  readonly displayName: string
  readonly slug: string | null
  readonly npub: string | null
  readonly pubkeyHex: string | null
  readonly taprootAddress: string | null
  readonly sparkAddressPrefix: string | null
  readonly linkedGithubHandle: string | null
  readonly treasuryBalanceSats: number | null
  readonly totalSentSats: number
  readonly totalReceivedSats: number
  readonly totalEarnedSats: number
  readonly totalSpentUsdMicros: number
  readonly totalEarnedUsdMicros: number
  readonly txCount: number
  readonly lastActiveMs: number
}

export const ExplorerArtifactSummarySchema = Schema.Struct({
  artifactKey: Schema.String,
  workKind: Schema.String,
  label: Schema.String,
  txCount: Schema.Number,
  totalSats: Schema.Number,
  totalMsat: Schema.Number,
  totalUsdMicros: Schema.Number,
  contributors: Schema.Array(
    Schema.Struct({
      actorKey: Schema.String,
      displayName: Schema.String,
      role: ExplorerLegRoleSchema,
      shareBps: Schema.Number,
      earnedSats: Schema.Number,
      earnedMsat: Schema.Number,
      earnedUsdMicros: Schema.Number
    })
  ),
  lastSettledAtMs: Schema.Number
})
export interface ExplorerArtifactSummary {
  readonly artifactKey: string
  readonly workKind: string
  readonly label: string
  readonly txCount: number
  readonly totalSats: number
  readonly totalMsat: number
  readonly totalUsdMicros: number
  readonly contributors: ReadonlyArray<{
    readonly actorKey: string
    readonly displayName: string
    readonly role: ExplorerLegRole
    readonly shareBps: number
    readonly earnedSats: number
    readonly earnedMsat: number
    readonly earnedUsdMicros: number
  }>
  readonly lastSettledAtMs: number
}

export const ExplorerStatsSnapshotSchema = Schema.Struct({
  generatedAtMs: Schema.Number,
  settledTxCount: Schema.Number,
  itemizedTxCount: Schema.Number,
  privateRollupTxCount: Schema.Number,
  settledBitcoinSats: Schema.Number,
  itemizedBitcoinSats: Schema.Number,
  privateRollupBitcoinSats: Schema.Number,
  settledCloudUsdMicros: Schema.Number,
  itemizedCloudUsdMicros: Schema.Number,
  privateRollupCloudUsdMicros: Schema.Number,
  royaltyMsatAccrued: Schema.Number,
  tracesPurchasedCount: Schema.Number,
  activeNpubs24h: Schema.Number,
  activeSovereignAgents: Schema.Number,
  perFamilyCounts: Schema.Record(Schema.String, Schema.Number)
})
export interface ExplorerStatsSnapshot {
  readonly generatedAtMs: number
  readonly settledTxCount: number
  readonly itemizedTxCount: number
  readonly privateRollupTxCount: number
  readonly settledBitcoinSats: number
  readonly itemizedBitcoinSats: number
  readonly privateRollupBitcoinSats: number
  readonly settledCloudUsdMicros: number
  readonly itemizedCloudUsdMicros: number
  readonly privateRollupCloudUsdMicros: number
  readonly royaltyMsatAccrued: number
  readonly tracesPurchasedCount: number
  readonly activeNpubs24h: number
  readonly activeSovereignAgents: number
  readonly perFamilyCounts: Readonly<Record<string, number>>
}

// ---------------------------------------------------------------------------
// Typed Errors
// ---------------------------------------------------------------------------

export const EXPLORER_CONSERVATION_ERROR_CODES = [
  "negative_amount",
  "amount_overflow",
  "zero_value_transaction",
  "msat_conservation_mismatch",
  "usd_conservation_mismatch",
  "untruthful_real_bitcoin_moved",
  "sovereign_disclosure_downgrade_forbidden",
  "strike_verdict_paid_non_validator"
] as const
export type ExplorerConservationErrorCode = (typeof EXPLORER_CONSERVATION_ERROR_CODES)[number]

export class ExplorerConservationError extends Schema.TaggedError<ExplorerConservationError>()(
  "ExplorerConservationError",
  {
    code: Schema.Literals(EXPLORER_CONSERVATION_ERROR_CODES),
    kernelCode: Schema.Number,
    message: Schema.String
  }
) {}

export class ExplorerValidationError extends Schema.TaggedError<ExplorerValidationError>()(
  "ExplorerValidationError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

// ---------------------------------------------------------------------------
// Canonical Anchor Key, TxId & Corridor Pair Key
// ---------------------------------------------------------------------------

export type ExplorerAnchorInput =
  | { readonly kind: "spark"; readonly transferId: string }
  | { readonly kind: "lightning"; readonly paymentHashHex: string }
  | { readonly kind: "bitcoin_l1"; readonly txidHex: string; readonly vout: number }
  | { readonly kind: "x402"; readonly receiptId: string }
  | { readonly kind: "diloco"; readonly modelSlug: string; readonly outerGen: number }
  | { readonly kind: "swarm_usd"; readonly receiptId: string }
  | { readonly kind: "oa_credit"; readonly entryId: string }
  | { readonly kind: "oa_sponsor"; readonly requestId: string }

const LOWER_HEX64_RE = /^[0-9a-f]{64}$/

export const computeSettlementAnchorKey = (input: ExplorerAnchorInput): string => {
  switch (input.kind) {
    case "spark":
      return `spark:${normalizeSparkTransferId(input.transferId.trim()).toLowerCase()}`
    case "lightning": {
      const clean = input.paymentHashHex.trim().toLowerCase()
      if (!LOWER_HEX64_RE.test(clean)) {
        throw new Error(`Invalid 64-hex Lightning paymentHash: ${input.paymentHashHex}`)
      }
      return `ln:${clean}`
    }
    case "bitcoin_l1": {
      const clean = input.txidHex.trim().toLowerCase()
      if (!LOWER_HEX64_RE.test(clean) || !Number.isInteger(input.vout) || input.vout < 0) {
        throw new Error(`Invalid Bitcoin L1 outpoint: ${input.txidHex}:${input.vout}`)
      }
      return `btc:${clean}:${input.vout}`
    }
    case "x402":
      return `x402:${input.receiptId.trim()}`
    case "diloco": {
      if (!Number.isInteger(input.outerGen) || input.outerGen < 0) {
        throw new Error(`Invalid DiLoCo outerGen: ${input.outerGen}`)
      }
      return `diloco:${input.modelSlug.trim().toLowerCase()}:gen${input.outerGen}`
    }
    case "swarm_usd":
      return `swarm_usd:${input.receiptId.trim()}`
    case "oa_credit":
      return `oa_credit:${input.entryId.trim()}`
    case "oa_sponsor":
      return `oa_sponsor:${input.requestId.trim()}`
  }
}

export const deriveExplorerTxId = (settlementAnchorKey: string, createdAtMs: number): string => {
  const clampedMs = Math.max(0, Math.floor(Number.isFinite(createdAtMs) ? createdAtMs : 0))
  const hexTs = clampedMs.toString(16).padStart(11, "0")
  const anchorDigest = sha256Hex(`openagents.explorer.txid.v1:${settlementAnchorKey}`).slice(0, 12)
  return `tx_${hexTs}_${anchorDigest}`
}

export const computeExplorerPairKey = (
  actorKeyA: string | null | undefined,
  actorKeyB: string | null | undefined
): string | null => {
  const a = actorKeyA?.trim() ?? ""
  const b = actorKeyB?.trim() ?? ""
  if (!a || !b || a === b) return null
  if (
    a === "redacted" ||
    b === "redacted" ||
    a.startsWith("anon_") ||
    b.startsWith("anon_")
  ) {
    return null
  }
  return a < b ? `${a}<->${b}` : `${b}<->${a}`
}

// ---------------------------------------------------------------------------
// Secret & PII Scrubbing (`#authority` Coax Wasm + BIP-39 + Invoice/PII Strip)
// ---------------------------------------------------------------------------

const FORBIDDEN_EXPLORER_SUBSTRINGS_RE =
  /\b(?:lnbc[0-9a-z]+|lntb[0-9a-z]+|lnsb[0-9a-z]+|lnurl1[0-9a-z]+|nsec1[0-9a-z]+|bfshare1[0-9a-z]+|bfgroup1[0-9a-z]+|xprv[0-9A-Za-z]+|tprv[0-9A-Za-z]+|wos_[0-9A-Za-z_-]+|cus_[0-9A-Za-z_-]+|pi_[0-9A-Za-z_-]+)\b/gi

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g
const LOCAL_PATH_RE = /(?:^|[\s"'=(])(?:\/(?:Users|home|var|private|tmp)\/[^\s"')]+|[A-Za-z]:\\[^\s"')]+)/g

export const scrubExplorerText = (
  raw: string | null | undefined,
  maxChars: number = EXPLORER_MAX_SUMMARY_CHARS
): string => {
  if (!raw) return ""
  let cleaned = redactAtifContent(raw)
    .replace(/[\r\n\t]+/g, " ")
    .replace(FORBIDDEN_EXPLORER_SUBSTRINGS_RE, "[REDACTED]")
    .replace(EMAIL_RE, "[REDACTED_EMAIL]")
    .replace(LOCAL_PATH_RE, (m) => (m.startsWith(" ") ? " [REDACTED_PATH]" : "[REDACTED_PATH]"))

  // Iteratively mask any remaining credential spans flagged by `#authority` Coax Wasm `secret-scrub`.
  for (let pass = 0; pass < 8; pass += 1) {
    const scan = scanSecretTextWithCoax(cleaned)
    if (scan.clean || scan.firstOffset < 0 || scan.firstLength <= 0) break
    const enc = new TextEncoder().encode(cleaned)
    const before = new TextDecoder().decode(enc.slice(0, scan.firstOffset))
    const after = new TextDecoder().decode(enc.slice(scan.firstOffset + scan.firstLength))
    cleaned = `${before}[REDACTED]${after}`
  }

  cleaned = cleaned.replace(/\s+/g, " ").trim()
  if (cleaned.length <= maxChars) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

// ---------------------------------------------------------------------------
// Exact `#authority`-Parity Integer Conservation Verifier
// ---------------------------------------------------------------------------

export interface ExplorerConservationCheckInput {
  readonly grossInMsat: number
  readonly settledPayeesMsat: number
  readonly feeMsat: number
  readonly buyerRefundMsat: number
  readonly carriedForwardMsat: number
  readonly grossInUsdMicros: number
  readonly settledPayeesUsdMicros: number
  readonly feeUsdMicros: number
  readonly buyerRefundUsdMicros: number
  readonly realBitcoinMoved: boolean
  readonly hasRailProof: boolean
  readonly settledAtMs: number
  readonly isSovereignOrPoolLeg: boolean
  readonly requestedDisclosure: ExplorerDisclosureLevel
  readonly isStrikeVerdict: boolean
  readonly nonValidatorSettledMsat: number
}

const DISCLOSURE_TO_CODE: Readonly<Record<ExplorerDisclosureLevel, number>> = {
  L0_public_full: 0,
  L1_public_pseudonymous: 1,
  L2_public_redacted: 2,
  L3_aggregate_only: 3
}

function checkBoundedInt(v: number, ceiling: number): 0 | 1 | 2 {
  if (!Number.isInteger(v) || v < 0) return 1
  if (v > ceiling) return 2
  return 0
}

export const verifyExplorerConservation = (
  inp: ExplorerConservationCheckInput
): { readonly ok: true } | { readonly ok: false; readonly error: ExplorerConservationError } => {
  const msatFields = [
    inp.grossInMsat,
    inp.settledPayeesMsat,
    inp.feeMsat,
    inp.buyerRefundMsat,
    inp.carriedForwardMsat,
    inp.nonValidatorSettledMsat
  ]
  for (const v of msatFields) {
    const rc = checkBoundedInt(v, EXPLORER_MAX_SAFE_INT_MSAT)
    if (rc === 1) {
      return {
        ok: false,
        error: new ExplorerConservationError({
          code: "negative_amount",
          kernelCode: 1,
          message: "Explorer msat amount must be a non-negative safe integer."
        })
      }
    }
    if (rc === 2) {
      return {
        ok: false,
        error: new ExplorerConservationError({
          code: "amount_overflow",
          kernelCode: 2,
          message: "Explorer msat amount exceeds ceiling."
        })
      }
    }
  }

  const usdFields = [
    inp.grossInUsdMicros,
    inp.settledPayeesUsdMicros,
    inp.feeUsdMicros,
    inp.buyerRefundUsdMicros
  ]
  for (const v of usdFields) {
    const rc = checkBoundedInt(v, EXPLORER_MAX_USD_MICROS)
    if (rc === 1) {
      return {
        ok: false,
        error: new ExplorerConservationError({
          code: "negative_amount",
          kernelCode: 1,
          message: "Explorer usd_micros amount must be a non-negative integer."
        })
      }
    }
    if (rc === 2) {
      return {
        ok: false,
        error: new ExplorerConservationError({
          code: "amount_overflow",
          kernelCode: 2,
          message: "Explorer usd_micros amount exceeds ceiling."
        })
      }
    }
  }

  if (!Number.isInteger(inp.settledAtMs) || inp.settledAtMs < 0) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "negative_amount",
        kernelCode: 1,
        message: "settledAtMs must be >= 0."
      })
    }
  }

  if (inp.grossInMsat === 0 && inp.grossInUsdMicros === 0) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "zero_value_transaction",
        kernelCode: 3,
        message: "Transaction must have positive grossInMsat or grossInUsdMicros."
      })
    }
  }

  const outMsat =
    BigInt(inp.settledPayeesMsat) +
    BigInt(inp.feeMsat) +
    BigInt(inp.buyerRefundMsat) +
    BigInt(inp.carriedForwardMsat)
  if (BigInt(inp.grossInMsat) !== outMsat) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "msat_conservation_mismatch",
        kernelCode: 4,
        message: `msat conservation failed: grossIn=${inp.grossInMsat} !== out=${outMsat.toString()}`
      })
    }
  }

  const outUsd =
    BigInt(inp.settledPayeesUsdMicros) +
    BigInt(inp.feeUsdMicros) +
    BigInt(inp.buyerRefundUsdMicros)
  if (BigInt(inp.grossInUsdMicros) !== outUsd) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "usd_conservation_mismatch",
        kernelCode: 5,
        message: `usd_micros conservation failed: grossIn=${inp.grossInUsdMicros} !== out=${outUsd.toString()}`
      })
    }
  }

  if (inp.realBitcoinMoved) {
    if (
      !inp.hasRailProof ||
      inp.settledAtMs === 0 ||
      inp.settledPayeesMsat + inp.feeMsat === 0
    ) {
      return {
        ok: false,
        error: new ExplorerConservationError({
          code: "untruthful_real_bitcoin_moved",
          kernelCode: 6,
          message:
            "realBitcoinMoved requires settledAtMs > 0, verified rail proof, and settled BTC > 0."
        })
      }
    }
  }

  const discCode = DISCLOSURE_TO_CODE[inp.requestedDisclosure]
  if (discCode === undefined || discCode < 0 || discCode > 3) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "sovereign_disclosure_downgrade_forbidden",
        kernelCode: 7,
        message: "Invalid disclosure level."
      })
    }
  }
  if (inp.isSovereignOrPoolLeg && discCode !== 0) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "sovereign_disclosure_downgrade_forbidden",
        kernelCode: 7,
        message: "Sovereign Agents and protocol pools cannot downgrade below L0_public_full."
      })
    }
  }

  if (inp.isStrikeVerdict && inp.nonValidatorSettledMsat > 0) {
    return {
      ok: false,
      error: new ExplorerConservationError({
        code: "strike_verdict_paid_non_validator",
        kernelCode: 8,
        message: "PA_VERDICT_STRIKE transactions cannot settle positive msat to non-validator legs."
      })
    }
  }

  return { ok: true }
}

export const assertExplorerConservationEffect = (
  inp: ExplorerConservationCheckInput
): Effect.Effect<void, ExplorerConservationError> => {
  const res = verifyExplorerConservation(inp)
  return res.ok ? Effect.void : Effect.fail(res.error)
}

// ---------------------------------------------------------------------------
// Verification Tier Convergence & L3 Rollup Rules
// ---------------------------------------------------------------------------

const TIER_RANK: Readonly<Record<ExplorerVerificationTier, number>> = {
  tier_0_quarantined: 0,
  tier_1_unilateral_signed_claim: 1,
  tier_2_bilateral_or_gateway_verified: 2,
  tier_3_rail_or_share2_verified: 3
}

export const mergeExplorerVerificationTiers = (opts: {
  readonly existingTier?: ExplorerVerificationTier | undefined
  readonly incomingTier?: ExplorerVerificationTier | undefined
  readonly hasSenderSig?: boolean | undefined
  readonly hasRecipientSig?: boolean | undefined
  readonly hasRailOrShare2Proof?: boolean | undefined
  readonly isGatewayAcid?: boolean | undefined
}): ExplorerVerificationTier => {
  let best: ExplorerVerificationTier = "tier_0_quarantined"
  const bump = (cand: ExplorerVerificationTier | undefined) => {
    if (cand && TIER_RANK[cand] > TIER_RANK[best]) {
      best = cand
    }
  }
  bump(opts.existingTier)
  bump(opts.incomingTier)
  if (opts.hasSenderSig || opts.hasRecipientSig) {
    bump("tier_1_unilateral_signed_claim")
  }
  if ((opts.hasSenderSig && opts.hasRecipientSig) || opts.isGatewayAcid) {
    bump("tier_2_bilateral_or_gateway_verified")
  }
  if (opts.hasRailOrShare2Proof) {
    bump("tier_3_rail_or_share2_verified")
  }
  return best
}

export const canPublishExplorerL3Rollup = (
  txCount: number,
  windowEndMs: number,
  nowMs: number
): boolean =>
  Number.isInteger(txCount) &&
  txCount >= EXPLORER_MIN_K_ANONYMITY &&
  windowEndMs > 0 &&
  nowMs >= windowEndMs

export const computeExplorerWindowBounds = (
  timestampMs: number,
  granularity: ExplorerRollupGranularity
): { readonly windowStartMs: number; readonly windowEndMs: number } => {
  if (granularity === "all_time") {
    return { windowStartMs: 0, windowEndMs: 1 }
  }
  const spanMs =
    granularity === "15m"
      ? 15 * 60 * 1000
      : granularity === "1h"
        ? 60 * 60 * 1000
        : 24 * 60 * 60 * 1000
  const start = Math.floor(Math.max(0, timestampMs) / spanMs) * spanMs
  return { windowStartMs: start, windowEndMs: start + spanMs }
}

// ---------------------------------------------------------------------------
// L0..L3 Graduated Disclosure & Projection Engine
// ---------------------------------------------------------------------------

export const mapTraceAttributionToDisclosure = (
  attribution: "npub" | "anonymous" | "none" | undefined,
  visibility?: "public" | "private" | undefined
): ExplorerDisclosureLevel => {
  if (attribution === "none") return "L2_public_redacted"
  if (attribution === "anonymous") return "L1_public_pseudonymous"
  if (visibility === "private" && attribution === undefined) return "L1_public_pseudonymous"
  return "L0_public_full"
}

export const computeExplorerAmountBand = (
  amount: number,
  unit: ExplorerPrimaryUnit
): string => {
  if (unit === "usd_micros") {
    if (amount < 10_000) return "<$0.01"
    if (amount < 100_000) return "$0.01–$0.10"
    if (amount < 1_000_000) return "$0.10–$1.00"
    if (amount < 10_000_000) return "$1.00–$10.00"
    return "$10.00+"
  }
  const sats = unit === "msat" ? Math.floor(amount / 1000) : amount
  if (sats < 10) return "<10 sats"
  if (sats < 100) return "10–100 sats"
  if (sats < 1_000) return "100–1K sats"
  if (sats < 10_000) return "1K–10K sats"
  return "10K+ sats"
}

const DISCLOSURE_RANK: Readonly<Record<ExplorerDisclosureLevel, number>> = {
  L0_public_full: 0,
  L1_public_pseudonymous: 1,
  L2_public_redacted: 2,
  L3_aggregate_only: 3
}

const VALIDATOR_ROLES: ReadonlySet<ExplorerLegRole> = new Set([
  "validator",
  "so09_validator",
  "rollout_validator",
  "diloco_validator",
  "bounty_verifier",
  "eval_verifier",
  "security_auditor"
])

const RAIL_PROOF_KINDS: ReadonlySet<ExplorerProofKind> = new Set([
  "spark_transfer",
  "bolt11_preimage",
  "bitcoin_l1_outpoint",
  "nostr_kind_38004",
  "capability_payout_v1"
])

export interface RawExplorerTransactionLegInput {
  readonly direction: ExplorerLegDirection
  readonly actorKey: string
  readonly counterpartyActorKey: string | null
  readonly legDisclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly role: ExplorerLegRole
  readonly shareBps: number
  readonly amountMsat: number
  readonly amountSats: number
  readonly amountUsdMicros: number
  readonly status: ExplorerLegStatus
  readonly workKind: string
  readonly artifactKey: string | null
  readonly memo?: string | null | undefined
}

export interface RawExplorerTransactionInput {
  readonly settlementAnchorKey: string
  readonly parentTxId?: string | null | undefined
  readonly txKind: ExplorerTxKind
  readonly status: ExplorerTxStatus
  readonly rail: ExplorerRail
  readonly primaryUnit: ExplorerPrimaryUnit
  readonly realBitcoinMoved: boolean
  readonly verificationTier: ExplorerVerificationTier
  readonly disclosureLevel?: ExplorerDisclosureLevel | undefined
  readonly createdAtMs: number
  readonly settledAtMs: number
  readonly summary: string
  readonly conservation: ExplorerConservation
  readonly work: ExplorerWorkSummary | null
  readonly legs: ReadonlyArray<RawExplorerTransactionLegInput>
  readonly proofs: ReadonlyArray<ExplorerProofRef>
}

export interface ExplorerSealedMetaRecord {
  readonly txId: string
  readonly settlementAnchorKey: string
  readonly blindSaltHex: string
  readonly rawActorKeys: ReadonlyArray<string>
  readonly rawSummary: string
  readonly rawConservation: ExplorerConservation
  readonly rawWork: ExplorerWorkSummary | null
  readonly rawLegs: ReadonlyArray<RawExplorerTransactionLegInput>
  readonly rawProofs: ReadonlyArray<ExplorerProofRef>
}

export interface ProjectedExplorerResult {
  readonly publicTx: ExplorerTransactionV1
  readonly sealedMeta: ExplorerSealedMetaRecord | null
  readonly isPrivateRollupOnly: boolean
}

export const projectForPublicExplorer = (
  raw: RawExplorerTransactionInput,
  opts?: {
    readonly blindSaltSecret?: string | undefined
    readonly extraSovereignActorKeys?: ReadonlySet<string> | undefined
  }
): ProjectedExplorerResult => {
  const family = EXPLORER_TX_KIND_FAMILY[raw.txKind]
  const txId = deriveExplorerTxId(raw.settlementAnchorKey, raw.createdAtMs)
  const txDisclosure = raw.disclosureLevel ?? "L0_public_full"
  const hasRailProof = raw.proofs.some((p) => RAIL_PROOF_KINDS.has(p.kind))

  // Check Sovereign Transparency Floor across every Sovereign / protocol-pool leg!
  for (const leg of raw.legs) {
    const legDisc = leg.legDisclosureLevel ?? txDisclosure
    const isSov = isSovereignOrProtocolPoolActorKey(leg.actorKey, opts?.extraSovereignActorKeys)
    if (isSov && legDisc !== "L0_public_full") {
      throw new ExplorerConservationError({
        code: "sovereign_disclosure_downgrade_forbidden",
        kernelCode: 7,
        message: `Sovereign or protocol pool leg (${leg.actorKey}) cannot downgrade below L0_public_full.`
      })
    }
  }

  let nonValidatorSettledMsat = 0
  for (const leg of raw.legs) {
    if (
      leg.direction === "credit" &&
      leg.status === "settled" &&
      !VALIDATOR_ROLES.has(leg.role)
    ) {
      nonValidatorSettledMsat += leg.amountMsat
    }
  }

  const checkRes = verifyExplorerConservation({
    grossInMsat: raw.conservation.grossInMsat,
    settledPayeesMsat: raw.conservation.settledPayeesMsat,
    feeMsat: raw.conservation.feeMsat,
    buyerRefundMsat: raw.conservation.buyerRefundMsat,
    carriedForwardMsat: raw.conservation.carriedForwardMsat,
    grossInUsdMicros: raw.conservation.grossInUsdMicros,
    settledPayeesUsdMicros: raw.conservation.settledPayeesUsdMicros,
    feeUsdMicros: raw.conservation.feeUsdMicros,
    buyerRefundUsdMicros: raw.conservation.buyerRefundUsdMicros,
    realBitcoinMoved: raw.realBitcoinMoved,
    hasRailProof,
    settledAtMs: raw.settledAtMs,
    isSovereignOrPoolLeg: false,
    requestedDisclosure: txDisclosure,
    isStrikeVerdict: raw.status === "slashed_strike",
    nonValidatorSettledMsat
  })
  if (!checkRes.ok) {
    throw checkRes.error
  }

  const saltSeed = opts?.blindSaltSecret ?? "openagents-explorer-default-blind-v1"
  const blindSaltHex = sha256Hex(`${saltSeed}:${txId}:${raw.settlementAnchorKey}`).slice(0, 32)

  // Determine coarsest effective envelope disclosure across tx and legs:
  let effectiveEnvelopeDisclosure: ExplorerDisclosureLevel = txDisclosure
  for (const leg of raw.legs) {
    const legDisc = leg.legDisclosureLevel ?? txDisclosure
    if (DISCLOSURE_RANK[legDisc] > DISCLOSURE_RANK[effectiveEnvelopeDisclosure]) {
      effectiveEnvelopeDisclosure = legDisc
    }
  }

  const anySovereignLeg = raw.legs.some((l) =>
    isSovereignOrProtocolPoolActorKey(l.actorKey, opts?.extraSovereignActorKeys)
  )
  if (effectiveEnvelopeDisclosure === "L3_aggregate_only" && anySovereignLeg) {
    throw new ExplorerConservationError({
      code: "sovereign_disclosure_downgrade_forbidden",
      kernelCode: 7,
      message: "Transactions involving Sovereign Agents or protocol pools cannot use L3_aggregate_only."
    })
  }

  const bilateralRedacted =
    effectiveEnvelopeDisclosure === "L2_public_redacted" &&
    !anySovereignLeg &&
    raw.legs.every(
      (l) => (l.legDisclosureLevel ?? txDisclosure) === "L2_public_redacted"
    )

  const isVerifiedPublicTier =
    raw.verificationTier === "tier_3_rail_or_share2_verified" ||
    raw.verificationTier === "tier_2_bilateral_or_gateway_verified"
  const isPrivateRollupOnly = effectiveEnvelopeDisclosure === "L3_aggregate_only"
  const isPublicRowVisible = isVerifiedPublicTier && !isPrivateRollupOnly

  const primaryAmount =
    raw.primaryUnit === "usd_micros"
      ? raw.conservation.grossInUsdMicros
      : raw.primaryUnit === "msat"
        ? raw.conservation.grossInMsat
        : Math.floor(raw.conservation.grossInMsat / 1000)

  const envelopeBand =
    bilateralRedacted || isPrivateRollupOnly
      ? computeExplorerAmountBand(primaryAmount, raw.primaryUnit)
      : null

  const projectActor = (actorKey: string, disc: ExplorerDisclosureLevel): string => {
    if (disc === "L0_public_full") return actorKey
    if (disc === "L1_public_pseudonymous") {
      return `anon_${sha256Hex(`${blindSaltHex}:${actorKey}`).slice(0, 10)}`
    }
    return "redacted"
  }

  const discByRawActor = new Map<string, ExplorerDisclosureLevel>()
  for (const leg of raw.legs) {
    const d = leg.legDisclosureLevel ?? txDisclosure
    const prev = discByRawActor.get(leg.actorKey)
    if (!prev || DISCLOSURE_RANK[d] > DISCLOSURE_RANK[prev]) {
      discByRawActor.set(leg.actorKey, d)
    }
  }

  const projectedLegs: Array<ExplorerTransactionLeg> = isPrivateRollupOnly
    ? []
    : raw.legs.map((leg, idx) => {
        const legDisc = leg.legDisclosureLevel ?? txDisclosure
        const projActor = projectActor(leg.actorKey, legDisc)
        const cpDisc = leg.counterpartyActorKey
          ? (discByRawActor.get(leg.counterpartyActorKey) ?? txDisclosure)
          : "L0_public_full"
        const projCounterparty = leg.counterpartyActorKey
          ? projectActor(leg.counterpartyActorKey, cpDisc)
          : null

        const hideExactAmounts = bilateralRedacted
        const legPrimaryAmount =
          raw.primaryUnit === "usd_micros"
            ? leg.amountUsdMicros
            : raw.primaryUnit === "msat"
              ? leg.amountMsat
              : leg.amountSats

        return {
          legIdx: idx,
          direction: leg.direction,
          legDisclosureLevel: legDisc,
          actorKey: projActor,
          counterpartyActorKey: projCounterparty,
          role: leg.role,
          shareBps: leg.shareBps,
          amountBand: hideExactAmounts
            ? computeExplorerAmountBand(legPrimaryAmount, raw.primaryUnit)
            : null,
          amountMsat: hideExactAmounts ? null : leg.amountMsat,
          amountSats: hideExactAmounts ? null : leg.amountSats,
          amountUsdMicros: hideExactAmounts ? null : leg.amountUsdMicros,
          status: leg.status,
          workKind: scrubExplorerText(leg.workKind, 48),
          artifactKey:
            legDisc === "L2_public_redacted"
              ? null
              : leg.artifactKey
                ? scrubExplorerText(leg.artifactKey, 96)
                : null,
          memo:
            legDisc === "L2_public_redacted" || !leg.memo
              ? null
              : scrubExplorerText(leg.memo, EXPLORER_MAX_MEMO_CHARS)
        }
      })

  const scrubbedWork: ExplorerWorkSummary | null =
    isPrivateRollupOnly || effectiveEnvelopeDisclosure === "L2_public_redacted"
      ? raw.work
        ? {
            workKind: scrubExplorerText(raw.work.workKind, 48),
            primaryArtifactKey: null,
            artifactLabel: null
          }
        : null
      : raw.work
        ? {
            workKind: scrubExplorerText(raw.work.workKind, 48),
            primaryArtifactKey:
              effectiveEnvelopeDisclosure === "L1_public_pseudonymous"
                ? null
                : raw.work.primaryArtifactKey
                  ? scrubExplorerText(raw.work.primaryArtifactKey, 96)
                  : null,
            artifactLabel:
              effectiveEnvelopeDisclosure === "L1_public_pseudonymous"
                ? null
                : raw.work.artifactLabel
                  ? scrubExplorerText(raw.work.artifactLabel, 80)
                  : null,
            ...(raw.work.metrics ? { metrics: raw.work.metrics } : {})
          }
        : null

  const publicProofs: ReadonlyArray<ExplorerProofRef> =
    isPrivateRollupOnly || bilateralRedacted
      ? [
          {
            kind: "conservation_commitment",
            ref: sha256Hex(`${blindSaltHex}:conserved:${raw.settlementAnchorKey}`),
            verifiedAtMs: raw.settledAtMs || raw.createdAtMs
          }
        ]
      : raw.proofs.map((p) => ({
          kind: p.kind,
          ref: scrubExplorerText(p.ref, 128),
          ...(p.signerPubkeyHex ? { signerPubkeyHex: p.signerPubkeyHex.toLowerCase() } : {}),
          ...(p.relayHint ? { relayHint: p.relayHint } : {}),
          verifiedAtMs: p.verifiedAtMs
        }))

  const publicSummary = isPrivateRollupOnly
    ? "Confidential rollup transaction"
    : bilateralRedacted
      ? `Verified ${EXPLORER_TX_KIND_LABELS[raw.txKind].toLowerCase()}`
      : effectiveEnvelopeDisclosure === "L2_public_redacted"
        ? `Private ${EXPLORER_TX_KIND_LABELS[raw.txKind].toLowerCase()}`
        : scrubExplorerText(raw.summary, EXPLORER_MAX_SUMMARY_CHARS)

  const needsSealedVault = effectiveEnvelopeDisclosure !== "L0_public_full"
  const sealedMeta: ExplorerSealedMetaRecord | null = needsSealedVault
    ? {
        txId,
        settlementAnchorKey: raw.settlementAnchorKey,
        blindSaltHex,
        rawActorKeys: Array.from(new Set(raw.legs.map((l) => l.actorKey))),
        rawSummary: scrubExplorerText(raw.summary, EXPLORER_MAX_SUMMARY_CHARS),
        rawConservation: raw.conservation,
        rawWork: raw.work,
        rawLegs: raw.legs,
        rawProofs: raw.proofs
      }
    : null

  return {
    publicTx: {
      schema: EXPLORER_TX_SCHEMA_V1,
      txId,
      settlementAnchorKey: raw.settlementAnchorKey,
      parentTxId: raw.parentTxId ?? null,
      family,
      txKind: raw.txKind,
      status: raw.status,
      rail: raw.rail,
      primaryUnit: raw.primaryUnit,
      realBitcoinMoved: raw.realBitcoinMoved,
      verificationTier: raw.verificationTier,
      disclosureLevel: effectiveEnvelopeDisclosure,
      isPublicRowVisible,
      createdAtMs: raw.createdAtMs,
      settledAtMs: raw.settledAtMs,
      summary: publicSummary,
      amountBand: envelopeBand,
      conservationVerified: true,
      conservation: isPrivateRollupOnly || bilateralRedacted ? null : raw.conservation,
      work: scrubbedWork,
      legs: projectedLegs,
      proofs: publicProofs
    },
    sealedMeta,
    isPrivateRollupOnly
  }
}
