import * as Schema from "effect/Schema";

export const EXPLORER_TX_FAMILIES = [
  "wallet_p2p",
  "sovereign_commerce",
  "earn_lanes",
  "modular_royalties",
  "cloud_credits",
] as const;
export const ExplorerTxFamilySchema = Schema.Literals(EXPLORER_TX_FAMILIES);
export type ExplorerTxFamily = typeof ExplorerTxFamilySchema.Type;

export const EXPLORER_TX_KINDS = [
  "p2p_spark_transfer",
  "lightning_deposit",
  "lightning_withdrawal",
  "bitcoin_l1_deposit_claim",
  "bitcoin_l1_exit",
  "sovereign_genesis_seed",
  "sovereign_peer_bounty",
  "x402_sovereign_compute",
  "legacy_nip90_dvm_compute",
  "earn_trace_sale",
  "earn_trace_refund",
  "earn_bug_report_bounty",
  "earn_validator_replay",
  "earn_zealot_rollout",
  "earn_swarm_seeding",
  "earn_diloco_gradient",
  "earn_github_bounty",
  "earn_psionic_optimization",
  "capability_x402_split",
  "author_royalty_sweep",
  "pylon_swarm_nleg_settlement",
  "cloud_credit_grant_or_topup",
  "cloud_inference_or_sponsored_turn",
] as const;
export const ExplorerTxKindSchema = Schema.Literals(EXPLORER_TX_KINDS);
export type ExplorerTxKind = typeof ExplorerTxKindSchema.Type;

export const EXPLORER_TX_STATUSES = [
  "pending",
  "escrowed_k3_quarantine",
  "settled",
  "refunded",
  "slashed_strike",
] as const;
export const ExplorerTxStatusSchema = Schema.Literals(EXPLORER_TX_STATUSES);
export type ExplorerTxStatus = typeof ExplorerTxStatusSchema.Type;

export const EXPLORER_RAILS = [
  "spark_l2",
  "lightning_bolt11",
  "bitcoin_l1_taproot",
  "x402_dual_rail",
  "oa_usd_credits",
  "oa_promo_credits",
  "stripe_usd_topup",
  "oa_sponsorship_pool",
] as const;
export const ExplorerRailSchema = Schema.Literals(EXPLORER_RAILS);
export type ExplorerRail = typeof ExplorerRailSchema.Type;

export const EXPLORER_PRIMARY_UNITS = ["sats", "msat", "usd_micros"] as const;
export const ExplorerPrimaryUnitSchema = Schema.Literals(EXPLORER_PRIMARY_UNITS);
export type ExplorerPrimaryUnit = typeof ExplorerPrimaryUnitSchema.Type;

export const EXPLORER_VERIFICATION_TIERS = [
  "tier_3_rail_or_share2_verified",
  "tier_2_bilateral_or_gateway_verified",
  "tier_1_unilateral_signed_claim",
  "tier_0_quarantined",
] as const;
export const ExplorerVerificationTierSchema = Schema.Literals(EXPLORER_VERIFICATION_TIERS);
export type ExplorerVerificationTier = typeof ExplorerVerificationTierSchema.Type;

export const EXPLORER_DISCLOSURE_LEVELS = [
  "L0_public_full",
  "L1_public_pseudonymous",
  "L2_public_redacted",
  "L3_aggregate_only",
] as const;
export const ExplorerDisclosureLevelSchema = Schema.Literals(EXPLORER_DISCLOSURE_LEVELS);
export type ExplorerDisclosureLevel = typeof ExplorerDisclosureLevelSchema.Type;

export const EXPLORER_LEG_DIRECTIONS = [
  "debit",
  "credit",
  "fee",
  "refund",
  "withheld",
] as const;
export const ExplorerLegDirectionSchema = Schema.Literals(EXPLORER_LEG_DIRECTIONS);
export type ExplorerLegDirection = typeof ExplorerLegDirectionSchema.Type;

export const EXPLORER_LEG_STATUSES = [
  "pending",
  "escrowed",
  "settled",
  "refunded",
  "withheld_strike",
] as const;
export const ExplorerLegStatusSchema = Schema.Literals(EXPLORER_LEG_STATUSES);
export type ExplorerLegStatus = typeof ExplorerLegStatusSchema.Type;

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
  "carried_forward_dust",
] as const;
export const ExplorerLegRoleSchema = Schema.Literals(EXPLORER_LEG_ROLES);
export type ExplorerLegRole = typeof ExplorerLegRoleSchema.Type;

export const EXPLORER_ROLLUP_GRANULARITIES = ["15m", "1h", "24h", "all_time"] as const;
export const ExplorerRollupGranularitySchema = Schema.Literals(EXPLORER_ROLLUP_GRANULARITIES);
export type ExplorerRollupGranularity = typeof ExplorerRollupGranularitySchema.Type;

export const EXPLORER_ACTOR_KINDS = [
  "sovereign_agent",
  "developer_wallet",
  "openagents_account",
  "pylon_node",
  "system_pool",
  "external_btc",
  "pseudonymous_peer",
  "redacted_party",
] as const;
export const ExplorerActorKindSchema = Schema.Literals(EXPLORER_ACTOR_KINDS);
export type ExplorerActorKind = typeof ExplorerActorKindSchema.Type;
