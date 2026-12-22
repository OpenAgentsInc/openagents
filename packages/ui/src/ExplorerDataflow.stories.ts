import {
  CANONICAL_SOVEREIGN_AGENTS,
  projectForPublicExplorer,
  type ExplorerActorSummary,
  type ExplorerArtifactSummary,
  type ExplorerRollupBucket,
  type ExplorerTransactionV1
} from "@openagentsinc/shared/explorer.ts"
import { Effect } from "effect"
import type { DataflowGraphState } from "./DataflowGraph.ts"
import {
  ExplorerActorSurface,
  ExplorerArtifactSurface,
  ExplorerOverviewSurface,
  ExplorerTxDetailSurface,
  type ExplorerFamilyTab,
  type ExplorerViewMode
} from "./explorer/index.ts"
import { control, defineStories } from "./library/story.ts"
import type { SplineGraphState } from "./SplineGraph.ts"

const ALICE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "alice")!
const BOB = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "bob")!
const CAROL = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "carol")!
const DAVE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!

const DEV_NPUB = "npub1cketv6f9k8h5j7m0w2x4z6q8r0t2y4u6i8o0p2a4s6d8f0g2h4j6vm02"
const WORKER_1 = "npub1wrk1q8z7x6c5v4b3n2m9l8k7j6h5g4f3d2s1a0p9o8i7u6y5t4r3e2w1q0"
const WORKER_2 = "npub1wrk2q8z7x6c5v4b3n2m9l8k7j6h5g4f3d2s1a0p9o8i7u6y5t4r3e2w1q0"
const WORKER_3 = "npub1wrk3q8z7x6c5v4b3n2m9l8k7j6h5g4f3d2s1a0p9o8i7u6y5t4r3e2w1q0"
const WORKER_FAULTY = "npub1bad9q8z7x6c5v4b3n2m9l8k7j6h5g4f3d2s1a0p9o8i7u6y5t4r3e2w1q0"
const VALIDATOR_1 = "npub1val1q8z7x6c5v4b3n2m9l8k7j6h5g4f3d2s1a0p9o8i7u6y5t4r3e2w1q0"

const BASE_TS = 1_766_430_000_000

const TX_GENESIS_SEED: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey:
    "btc:8f2e9a4c1d7b6e3f0a5c8d2e4b7a1c9f6e3d0b5a8c2f4e7d1b9a6c3e0f5d8a2b:0",
  txKind: "sovereign_genesis_seed",
  status: "settled",
  rail: "bitcoin_l1_taproot",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 3_600_000,
  settledAtMs: BASE_TS - 3_590_000,
  summary: "Mainnet genesis 2,500-sat Sovereign Agent pool",
  conservation: {
    grossInMsat: 2_500_000,
    settledPayeesMsat: 2_500_000,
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
    workKind: "Genesis NIP-SOV treasury funding",
    primaryArtifactKey: null,
    artifactLabel: null
  },
  legs: [
    {
      direction: "debit",
      actorKey: "pool:openagents_genesis",
      counterpartyActorKey: ALICE.actorKey,
      role: "seed_sponsor",
      shareBps: 10_000,
      amountMsat: 2_500_000,
      amountSats: 2_500,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Genesis seed",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: ALICE.actorKey,
      counterpartyActorKey: "pool:openagents_genesis",
      role: "seed_grant",
      shareBps: 4_000,
      amountMsat: 1_000_000,
      amountSats: 1_000,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Genesis seed",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: BOB.actorKey,
      counterpartyActorKey: "pool:openagents_genesis",
      role: "seed_grant",
      shareBps: 2_000,
      amountMsat: 500_000,
      amountSats: 500,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Genesis seed",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: CAROL.actorKey,
      counterpartyActorKey: "pool:openagents_genesis",
      role: "seed_grant",
      shareBps: 2_000,
      amountMsat: 500_000,
      amountSats: 500,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Genesis seed",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: DAVE.actorKey,
      counterpartyActorKey: "pool:openagents_genesis",
      role: "seed_grant",
      shareBps: 2_000,
      amountMsat: 500_000,
      amountSats: 500,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Genesis seed",
      artifactKey: null
    }
  ],
  proofs: [
    {
      kind: "bitcoin_l1_outpoint",
      ref: "8f2e9a4c1d7b6e3f0a5c8d2e4b7a1c9f6e3d0b5a8c2f4e7d1b9a6c3e0f5d8a2b:0",
      verifiedAtMs: BASE_TS - 3_590_000
    }
  ]
}).publicTx

const TX_ALICE_CAROL_BOUNTY: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2a0-4c11-7e80-9a12-bc0011223344",
  txKind: "sovereign_peer_bounty",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 240_000,
  settledAtMs: BASE_TS - 238_000,
  summary: "Tick 5a multi-relay security audit",
  conservation: {
    grossInMsat: 100_000,
    settledPayeesMsat: 100_000,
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
    workKind: "Multi-relay security audit",
    primaryArtifactKey: "gh:OpenAgentsInc/openagents#15017",
    artifactLabel: "Multi-relay audit"
  },
  legs: [
    {
      direction: "debit",
      actorKey: ALICE.actorKey,
      counterpartyActorKey: CAROL.actorKey,
      role: "bounty_poster",
      shareBps: 10_000,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Security audit",
      artifactKey: "gh:OpenAgentsInc/openagents#15017"
    },
    {
      direction: "credit",
      actorKey: CAROL.actorKey,
      counterpartyActorKey: ALICE.actorKey,
      role: "security_auditor",
      shareBps: 10_000,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Security audit",
      artifactKey: "gh:OpenAgentsInc/openagents#15017"
    }
  ],
  proofs: [
    {
      kind: "spark_transfer",
      ref: "spark:0195f2a0-4c11-7e80-9a12-bc0011223344",
      verifiedAtMs: BASE_TS - 238_000
    }
  ]
}).publicTx

const TX_DAVE_TRACE_SALE: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2a9-8d22-7c10-b344-dd5566778899",
  txKind: "earn_trace_sale",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 12_000,
  settledAtMs: BASE_TS - 11_000,
  summary: "ATIF-v2.0 verified coding trace (5 steps)",
  conservation: {
    grossInMsat: 25_000,
    settledPayeesMsat: 25_000,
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
    workKind: "ATIF-v2.0 trace sale",
    primaryArtifactKey: "atif:coder-new-53d53110",
    artifactLabel: "atif:coder-new-53d53110"
  },
  legs: [
    {
      direction: "debit",
      actorKey: DAVE.actorKey,
      counterpartyActorKey: `npub:${DEV_NPUB}`,
      role: "trace_buyer",
      shareBps: 10_000,
      amountMsat: 25_000,
      amountSats: 25,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "ATIF-v2.0 trace",
      artifactKey: "atif:coder-new-53d53110"
    },
    {
      direction: "credit",
      actorKey: `npub:${DEV_NPUB}`,
      counterpartyActorKey: DAVE.actorKey,
      role: "trace_seller",
      shareBps: 10_000,
      amountMsat: 25_000,
      amountSats: 25,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "ATIF-v2.0 trace",
      artifactKey: "atif:coder-new-53d53110"
    }
  ],
  proofs: [
    {
      kind: "spark_transfer",
      ref: "spark:0195f2a9-8d22-7c10-b344-dd5566778899",
      verifiedAtMs: BASE_TS - 11_000
    }
  ]
}).publicTx

const TX_MODULAR_SHAPLEY_SPLIT: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "x402:rcpt_zealot_shapley_0195f2b0",
  txKind: "capability_x402_split",
  status: "settled",
  rail: "x402_dual_rail",
  primaryUnit: "msat",
  realBitcoinMoved: false,
  verificationTier: "tier_2_bilateral_or_gateway_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 41_000,
  settledAtMs: BASE_TS - 40_000,
  summary: "deep-research-x402 + select-splade + ATIF trace split",
  conservation: {
    grossInMsat: 6_000,
    settledPayeesMsat: 5_000,
    feeMsat: 0,
    buyerRefundMsat: 0,
    carriedForwardMsat: 1_000,
    grossInUsdMicros: 6_000,
    settledPayeesUsdMicros: 6_000,
    feeUsdMicros: 0,
    buyerRefundUsdMicros: 0,
    conserved: true
  },
  work: {
    workKind: "LOCO Shapley capability invocation",
    primaryArtifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a",
    artifactLabel: "select-splade"
  },
  legs: [
    {
      direction: "debit",
      actorKey: "acct_8f31a9c02b",
      counterpartyActorKey: null,
      role: "compute_buyer",
      shareBps: 10_000,
      amountMsat: 6_000,
      amountSats: 6,
      amountUsdMicros: 6_000,
      status: "settled",
      workKind: "Capability call",
      artifactKey: "plugin:openagents/deep-research-x402"
    },
    {
      direction: "credit",
      actorKey: BOB.actorKey,
      counterpartyActorKey: "acct_8f31a9c02b",
      role: "plugin_author",
      shareBps: 3_334,
      amountMsat: 2_000,
      amountSats: 2,
      amountUsdMicros: 2_000,
      status: "settled",
      workKind: "Plugin royalty",
      artifactKey: "plugin:openagents/deep-research-x402"
    },
    {
      direction: "credit",
      actorKey: CAROL.actorKey,
      counterpartyActorKey: "acct_8f31a9c02b",
      role: "cartridge_author",
      shareBps: 2_000,
      amountMsat: 1_200,
      amountSats: 1,
      amountUsdMicros: 1_200,
      status: "settled",
      workKind: "ZCT1 cartridge royalty",
      artifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a"
    },
    {
      direction: "credit",
      actorKey: "pool:openagents_diloco",
      counterpartyActorKey: "acct_8f31a9c02b",
      role: "trunk_diloco_pool",
      shareBps: 1_666,
      amountMsat: 1_000,
      amountSats: 1,
      amountUsdMicros: 1_000,
      status: "settled",
      workKind: "ZTR1 trunk pool",
      artifactKey: "diloco:zealot-select-v1:gen42"
    },
    {
      direction: "credit",
      actorKey: `npub:${DEV_NPUB}`,
      counterpartyActorKey: "acct_8f31a9c02b",
      role: "trace_contributor",
      shareBps: 1_333,
      amountMsat: 800,
      amountSats: 0,
      amountUsdMicros: 800,
      status: "settled",
      workKind: "ATIF trace royalty",
      artifactKey: "atif:coder-new-53d53110"
    },
    {
      direction: "withheld",
      actorKey: "pool:openagents_royalty_carry",
      counterpartyActorKey: "acct_8f31a9c02b",
      role: "carried_forward_dust",
      shareBps: 1_667,
      amountMsat: 1_000,
      amountSats: 1,
      amountUsdMicros: 1_000,
      status: "settled",
      workKind: "Sub-satoshi sweep carry",
      artifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a"
    }
  ],
  proofs: [
    {
      kind: "x402_capability_receipt",
      ref: "x402:rcpt_zealot_shapley_0195f2b0",
      verifiedAtMs: BASE_TS - 40_000
    },
    {
      kind: "stack_quarantine_receipt",
      ref: "x402:sq_loco_10000bps_0195f2b0",
      verifiedAtMs: BASE_TS - 40_000
    }
  ]
}).publicTx

const TX_DILOCO_STRIKE_SLASH: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "diloco:zealot-select-v1:gen42",
  txKind: "earn_diloco_gradient",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 540_000,
  settledAtMs: BASE_TS - 535_000,
  summary: "zealot-select-v1 gen 42 (1 strike withheld)",
  conservation: {
    grossInMsat: 400_000,
    settledPayeesMsat: 400_000,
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
    workKind: "Zealot DiLoCo outer step",
    primaryArtifactKey: "diloco:zealot-select-v1:gen42",
    artifactLabel: "zealot-select-v1 gen 42"
  },
  legs: [
    {
      direction: "debit",
      actorKey: "pool:openagents_diloco",
      counterpartyActorKey: null,
      role: "payer",
      shareBps: 10_000,
      amountMsat: 400_000,
      amountSats: 400,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "DiLoCo epoch",
      artifactKey: "diloco:zealot-select-v1:gen42"
    },
    {
      direction: "credit",
      actorKey: `npub:${WORKER_1}`,
      counterpartyActorKey: "pool:openagents_diloco",
      role: "diloco_worker",
      shareBps: 2_500,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Gradient shard 1",
      artifactKey: "diloco:zealot-select-v1:gen42"
    },
    {
      direction: "credit",
      actorKey: `npub:${WORKER_2}`,
      counterpartyActorKey: "pool:openagents_diloco",
      role: "diloco_worker",
      shareBps: 2_500,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Gradient shard 2",
      artifactKey: "diloco:zealot-select-v1:gen42"
    },
    {
      direction: "credit",
      actorKey: `npub:${WORKER_3}`,
      counterpartyActorKey: "pool:openagents_diloco",
      role: "diloco_worker",
      shareBps: 2_500,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Gradient shard 3",
      artifactKey: "diloco:zealot-select-v1:gen42"
    },
    {
      direction: "withheld",
      actorKey: `npub:${WORKER_FAULTY}`,
      counterpartyActorKey: "pool:openagents_diloco",
      role: "diloco_worker",
      shareBps: 0,
      amountMsat: 0,
      amountSats: 0,
      amountUsdMicros: 0,
      status: "withheld_strike",
      workKind: "PA_VERDICT_STRIKE",
      artifactKey: "diloco:zealot-select-v1:gen42"
    },
    {
      direction: "credit",
      actorKey: `npub:${VALIDATOR_1}`,
      counterpartyActorKey: "pool:openagents_diloco",
      role: "diloco_validator",
      shareBps: 2_500,
      amountMsat: 100_000,
      amountSats: 100,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Validator replay",
      artifactKey: "diloco:zealot-select-v1:gen42"
    }
  ],
  proofs: [
    {
      kind: "spark_transfer",
      ref: "spark:0195f2c0-7788-7a00-8899-001122334455",
      verifiedAtMs: BASE_TS - 535_000
    }
  ]
}).publicTx

const TX_DAVE_L2_REDACTED: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2d4-3344-7b11-9900-aabbccddeeff",
  txKind: "earn_trace_sale",
  status: "settled",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: true,
  verificationTier: "tier_3_rail_or_share2_verified",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 360_000,
  settledAtMs: BASE_TS - 358_000,
  summary: "Verified conservation",
  conservation: {
    grossInMsat: 40_000,
    settledPayeesMsat: 40_000,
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
    workKind: "Private ATIF-v2.0 trace",
    primaryArtifactKey: "atif:private-9911",
    artifactLabel: "Private trace"
  },
  legs: [
    {
      direction: "debit",
      actorKey: DAVE.actorKey,
      counterpartyActorKey: "npub:npub1privateseller000000000000000000000000000000000000000",
      legDisclosureLevel: "L0_public_full",
      role: "trace_buyer",
      shareBps: 10_000,
      amountMsat: 40_000,
      amountSats: 40,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Private trace",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: "npub:npub1privateseller00000000000000000000000000000000000",
      counterpartyActorKey: DAVE.actorKey,
      legDisclosureLevel: "L2_public_redacted",
      role: "trace_seller",
      shareBps: 10_000,
      amountMsat: 40_000,
      amountSats: 40,
      amountUsdMicros: 0,
      status: "settled",
      workKind: "Private trace",
      artifactKey: "atif:private-9911"
    }
  ],
  proofs: [
    {
      kind: "spark_transfer",
      ref: "spark:0195f2d4-3344-7b11-9900-aabbccddeeff",
      verifiedAtMs: BASE_TS - 358_000
    }
  ]
}).publicTx

const TX_UNCONFIRMED_TIER1: ExplorerTransactionV1 = projectForPublicExplorer({
  settlementAnchorKey: "spark:0195f2e8-9999-7f00-aaaa-111122223333",
  txKind: "p2p_spark_transfer",
  status: "pending",
  rail: "spark_l2",
  primaryUnit: "sats",
  realBitcoinMoved: false,
  verificationTier: "tier_1_unilateral_signed_claim",
  disclosureLevel: "L0_public_full",
  createdAtMs: BASE_TS - 5_000,
  settledAtMs: 0,
  summary: "Unilateral sender claim awaiting counterparty sync",
  conservation: {
    grossInMsat: 50_000,
    settledPayeesMsat: 50_000,
    feeMsat: 0,
    buyerRefundMsat: 0,
    carriedForwardMsat: 0,
    grossInUsdMicros: 0,
    settledPayeesUsdMicros: 0,
    feeUsdMicros: 0,
    buyerRefundUsdMicros: 0,
    conserved: true
  },
  work: null,
  legs: [
    {
      direction: "debit",
      actorKey: `npub:${DEV_NPUB}`,
      counterpartyActorKey: BOB.actorKey,
      role: "peer_sender",
      shareBps: 10_000,
      amountMsat: 50_000,
      amountSats: 50,
      amountUsdMicros: 0,
      status: "pending",
      workKind: "Peer transfer",
      artifactKey: null
    },
    {
      direction: "credit",
      actorKey: BOB.actorKey,
      counterpartyActorKey: `npub:${DEV_NPUB}`,
      role: "peer_recipient",
      shareBps: 10_000,
      amountMsat: 50_000,
      amountSats: 50,
      amountUsdMicros: 0,
      status: "pending",
      workKind: "Peer transfer",
      artifactKey: null
    }
  ],
  proofs: [
    {
      kind: "nostr_kind_30180",
      ref: "nostr:unilateral_claim_event_998877",
      verifiedAtMs: BASE_TS - 5_000
    }
  ]
}).publicTx

const CLOSED_L3_ROLLUP_BUCKET: ExplorerRollupBucket = {
  bucketKey: "1h:1766426400000:cloud_credits:oa_usd_credits",
  granularity: "1h",
  windowStartMs: BASE_TS - 3_600_000,
  windowEndMs: BASE_TS,
  family: "cloud_credits",
  txKind: "cloud_inference_or_sponsored_turn",
  rail: "oa_usd_credits",
  itemizedTxCount: 12,
  itemizedSats: 0,
  itemizedMsat: 0,
  itemizedUsdMicros: 1_240_000,
  privateRollupTxCount: 42,
  privateRollupSats: 0,
  privateRollupMsat: 0,
  privateRollupUsdMicros: 3_180_000,
  isPrivateRollupPublished: true
}

const DAVE_ACTOR_FIXTURE: ExplorerActorSummary = {
  actorKey: DAVE.actorKey,
  actorKind: "sovereign_agent",
  displayName: "Dave",
  slug: "dave",
  npub: DAVE.npub,
  pubkeyHex: DAVE.pubkeyHex,
  taprootAddress: DAVE.taprootAddress,
  sparkAddressPrefix: DAVE.sparkAddress.slice(0, 20),
  linkedGithubHandle: null,
  treasuryBalanceSats: 475,
  totalSentSats: 65,
  totalReceivedSats: 500,
  totalEarnedSats: 500,
  totalSpentUsdMicros: 0,
  totalEarnedUsdMicros: 0,
  txCount: 3,
  lastActiveMs: BASE_TS - 11_000
}

const SELECT_SPLADE_ARTIFACT_FIXTURE: ExplorerArtifactSummary = {
  artifactKey: "cartridge:oa.zealot.select-splade.v1@9f8e7d6c5b4a",
  workKind: "ZCT1 LOCO cartridge",
  label: "select-splade",
  txCount: 38,
  totalSats: 45,
  totalMsat: 45_600,
  totalUsdMicros: 45_600,
  contributors: [
    {
      actorKey: CAROL.actorKey,
      displayName: "Carol",
      role: "cartridge_author",
      shareBps: 5_000,
      earnedSats: 22,
      earnedMsat: 22_800,
      earnedUsdMicros: 22_800
    },
    {
      actorKey: "pool:openagents_diloco",
      displayName: "Training pool",
      role: "trunk_diloco_pool",
      shareBps: 3_000,
      earnedSats: 13,
      earnedMsat: 13_680,
      earnedUsdMicros: 13_680
    },
    {
      actorKey: `npub:${DEV_NPUB}`,
      displayName: "npub1cket…vm02",
      role: "trace_contributor",
      shareBps: 2_000,
      earnedSats: 9,
      earnedMsat: 9_120,
      earnedUsdMicros: 9_120
    }
  ],
  lastSettledAtMs: BASE_TS - 40_000
}

type ScenarioKey =
  | "sovereign"
  | "modular"
  | "diloco"
  | "privacy"
  | "tier1"

const readDataflowState = (raw: string): DataflowGraphState => {
  const [view, selectedId, focusedId] = raw.split("|")
  return {
    view: view === "list" ? "list" : "graph",
    selectedId: selectedId ? selectedId : null,
    focusedId: focusedId ? focusedId : null
  }
}

const writeDataflowState = (s: DataflowGraphState): string =>
  `${s.view}|${s.selectedId ?? ""}|${s.focusedId ?? ""}`

const readSplineState = (raw: string): SplineGraphState => {
  const [view, selectedId, focusedId] = raw.split("|")
  return {
    view: view === "list" ? "list" : "graph",
    selectedId: selectedId ? selectedId : null,
    focusedId: focusedId ? focusedId : null
  }
}

const writeSplineState = (s: SplineGraphState): string =>
  `${s.view}|${s.selectedId ?? ""}|${s.focusedId ?? ""}`

export default defineStories({
  group: "Patterns",
  title: "ExplorerOverviewSurface",
  covers: [
    "ExplorerTxDetailSurface",
    "ExplorerActorSurface",
    "ExplorerArtifactSurface"
  ],
  spec: "COMPONENT-LIBRARY.md#430-dataflowgraph",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-strong",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert",
    "--oa-sem-info"
  ],
  args: {
    surface: control.select(
      ["overview", "tx", "actor", "artifact"] as const,
      "overview"
    ),
    scenario: control.select(
      ["sovereign", "modular", "diloco", "privacy", "tier1"] as ReadonlyArray<ScenarioKey>,
      "sovereign"
    ),
    viewMode: control.select(
      ["dataflow", "topology", "list"] as ReadonlyArray<ExplorerViewMode>,
      "dataflow"
    ),
    family: control.select(
      [
        "all",
        "wallet_p2p",
        "sovereign_commerce",
        "earn_lanes",
        "modular_royalties",
        "cloud_credits"
      ] as ReadonlyArray<ExplorerFamilyTab>,
      "all"
    ),
    searchQuery: control.text(""),
    dfState: control.text("graph||"),
    topoState: control.text("graph||"),
    inspectorAdvancedOpen: control.boolean(false),
    advancedOpen: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const dfState = readDataflowState(args.dfState)
    const topoState = readSplineState(args.topoState)
    const compact = ctx.viewport === 390

    if (args.surface === "actor") {
      return ExplorerActorSurface(h, {
        keyPrefix: ctx.key,
        actor: DAVE_ACTOR_FIXTURE,
        legs: [...TX_DAVE_TRACE_SALE.legs, ...TX_DAVE_L2_REDACTED.legs],
        dataflowState: dfState,
        onDataflowState: (next) => ctx.set("dfState", writeDataflowState(next)),
        inspectorAdvancedOpen: args.inspectorAdvancedOpen,
        onInspectorAdvancedOpenChange: (open) =>
          ctx.set("inspectorAdvancedOpen", open),
        advancedOpen: args.advancedOpen,
        onAdvancedOpenChange: (open) => ctx.set("advancedOpen", open),
        compact,
        testId: "story-explorer-actor"
      })
    }

    if (args.surface === "artifact") {
      return ExplorerArtifactSurface(h, {
        keyPrefix: ctx.key,
        artifact: SELECT_SPLADE_ARTIFACT_FIXTURE,
        dataflowState: dfState,
        onDataflowState: (next) => ctx.set("dfState", writeDataflowState(next)),
        inspectorAdvancedOpen: args.inspectorAdvancedOpen,
        onInspectorAdvancedOpenChange: (open) =>
          ctx.set("inspectorAdvancedOpen", open),
        advancedOpen: args.advancedOpen,
        onAdvancedOpenChange: (open) => ctx.set("advancedOpen", open),
        compact,
        testId: "story-explorer-artifact"
      })
    }

    if (args.surface === "tx") {
      const txByScenario: Readonly<Record<ScenarioKey, ExplorerTransactionV1>> = {
        sovereign: TX_DAVE_TRACE_SALE,
        modular: TX_MODULAR_SHAPLEY_SPLIT,
        diloco: TX_DILOCO_STRIKE_SLASH,
        privacy: TX_DAVE_L2_REDACTED,
        tier1: TX_UNCONFIRMED_TIER1
      }
      const tx = txByScenario[args.scenario as ScenarioKey] ?? TX_MODULAR_SHAPLEY_SPLIT
      return ExplorerTxDetailSurface(h, {
        keyPrefix: ctx.key,
        tx,
        viewMode: args.viewMode === "list" ? "list" : "dataflow",
        onViewModeChange: (mode) => ctx.set("viewMode", mode),
        dataflowState: dfState,
        onDataflowState: (next) => ctx.set("dfState", writeDataflowState(next)),
        inspectorAdvancedOpen: args.inspectorAdvancedOpen,
        onInspectorAdvancedOpenChange: (open) =>
          ctx.set("inspectorAdvancedOpen", open),
        advancedOpen: args.advancedOpen,
        onAdvancedOpenChange: (open) => ctx.set("advancedOpen", open),
        onSelectActor: (actorKey) => ctx.action("SelectActor", actorKey),
        onSelectArtifact: (artKey) => ctx.action("SelectArtifact", artKey),
        compact,
        testId: `story-explorer-tx-${args.scenario}`
      })
    }

    const overviewTxs: ReadonlyArray<ExplorerTransactionV1> =
      args.scenario === "privacy"
        ? [TX_DAVE_L2_REDACTED, TX_DAVE_TRACE_SALE, TX_ALICE_CAROL_BOUNTY]
        : args.scenario === "tier1"
          ? [TX_UNCONFIRMED_TIER1]
          : [TX_GENESIS_SEED, TX_ALICE_CAROL_BOUNTY, TX_DAVE_TRACE_SALE]

    const overviewRollups: ReadonlyArray<ExplorerRollupBucket> =
      args.scenario === "privacy" ? [CLOSED_L3_ROLLUP_BUCKET] : []

    return ExplorerOverviewSurface(h, {
      keyPrefix: ctx.key,
      viewMode: args.viewMode as ExplorerViewMode,
      onViewModeChange: (mode) => ctx.set("viewMode", mode),
      family: args.family as ExplorerFamilyTab,
      onFamilyChange: (fam) => ctx.set("family", fam),
      searchQuery: args.searchQuery,
      onSearchInput: (q) => ctx.set("searchQuery", q),
      transactions: overviewTxs,
      rollups: overviewRollups,
      dataflowState: dfState,
      onDataflowState: (next) => ctx.set("dfState", writeDataflowState(next)),
      topologyState: topoState,
      onTopologyState: (next) => ctx.set("topoState", writeSplineState(next)),
      inspectorAdvancedOpen: args.inspectorAdvancedOpen,
      onInspectorAdvancedOpenChange: (open) =>
        ctx.set("inspectorAdvancedOpen", open),
      onSelectTx: (txId) => ctx.action("SelectTx", txId),
      onSelectActor: (actorKey) => ctx.action("SelectActor", actorKey),
      hasMore: true,
      onLoadMore: ctx.action("LoadMore"),
      markdownHref: "/explorer.md",
      nowMs: BASE_TS,
      compact,
      testId: `story-explorer-${args.scenario}`
    })
  },
  stories: {
    MainnetSovereignOverview: {
      args: {
        surface: "overview",
        scenario: "sovereign",
        viewMode: "dataflow"
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play.expect(Locator.testId("story-explorer-sovereign-dataflow-svg")).toExist()
          yield* play
            .expect(Locator.testId("story-explorer-sovereign-dataflow-unit-group:sovereign"))
            .toExist()
          yield* play.click(
            Locator.testId("story-explorer-sovereign-dataflow-unit-sink:dave")
          )
          yield* play
            .expect(Locator.testId("story-explorer-sovereign-dataflow-inspector"))
            .toExist()
        })
    },
    ModularZealotShapleySplit: {
      args: {
        surface: "tx",
        scenario: "modular",
        viewMode: "dataflow"
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play
            .expect(Locator.testId("story-explorer-tx-modular-dataflow-svg"))
            .toExist()
          yield* play
            .expect(
              Locator.testId("story-explorer-tx-modular-dataflow-unit-gate:conservation")
            )
            .toHaveAttribute("data-ring", "ok")
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-tx-modular-dataflow-link-link:fb:payee:5->gate:conservation"
              )
            )
            .toHaveAttribute("data-feedback", "true")
          yield* play
            .expect(Locator.testId("story-explorer-tx-modular-leg-artifact-2"))
            .toExist()
        })
    },
    DiLoCoStrikeSlash: {
      args: {
        surface: "tx",
        scenario: "diloco",
        viewMode: "dataflow"
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play
            .expect(Locator.testId("story-explorer-tx-diloco-dataflow-svg"))
            .toExist()
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-tx-diloco-dataflow-link-link:gate:conservation->payee:1"
              )
            )
            .toHaveAttribute("data-status", "evidence_backed")
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-tx-diloco-dataflow-link-link:gate:conservation->payee:4"
              )
            )
            .toHaveAttribute("data-status", "blocked")
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-tx-diloco-dataflow-link-link:gate:conservation->payee:5"
              )
            )
            .toHaveAttribute("data-status", "evidence_backed")
        })
    },
    GraduatedPrivacyL2AndL3Rollup: {
      args: {
        surface: "overview",
        scenario: "privacy",
        viewMode: "dataflow"
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-privacy-dataflow-unit-group:confidential-rollup"
              )
            )
            .toExist()
          yield* play
            .expect(
              Locator.testId(
                `story-explorer-privacy-rollup-ring-${CLOSED_L3_ROLLUP_BUCKET.bucketKey}`
              )
            )
            .toHaveAttribute("data-state", "phase")
          const redacted = Locator.testId(
            `story-explorer-privacy-redacted-${TX_DAVE_L2_REDACTED.txId}`
          )
          yield* play.expect(redacted).toHaveAttribute("data-revealed", "false")
          yield* play.click(redacted)
          yield* play.expect(redacted).toHaveAttribute("data-revealed", "true")
        })
    },
    UnconfirmedTier1NoLight: {
      args: {
        surface: "tx",
        scenario: "tier1",
        viewMode: "dataflow"
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-tx-tier1-dataflow-link-link:payer:0->gate:conservation"
              )
            )
            .toHaveAttribute("data-status", "warn")
          yield* play
            .expect(
              Locator.testId(
                "story-explorer-tx-tier1-dataflow-link-link:gate:conservation->payee:1"
              )
            )
            .toHaveAttribute("data-status", "warn")
        })
    },
    TopologyAndListModes: {
      args: {
        surface: "overview",
        scenario: "sovereign",
        viewMode: "dataflow"
      },
      play: ({ play, Locator }) =>
        Effect.gen(function* () {
          const canvas = Locator.testId("story-explorer-sovereign-dataflow-canvas")
          yield* play.focus(canvas)
          yield* play.keydown(canvas, "ArrowRight")
          yield* play.keydown(canvas, "Enter")
          yield* play
            .expect(Locator.testId("story-explorer-sovereign-dataflow-inspector"))
            .toExist()
          yield* play.keydown(canvas, "Escape")
          yield* play
            .expect(Locator.testId("story-explorer-sovereign-dataflow-inspector"))
            .toBeAbsent()

          yield* play.click(Locator.testId("story-explorer-sovereign-mode-topology"))
          yield* play
            .expect(Locator.testId("story-explorer-sovereign-stage-topology"))
            .toExist()

          yield* play.click(Locator.testId("story-explorer-sovereign-mode-list"))
          yield* play
            .expect(Locator.testId("story-explorer-sovereign-stage-topology"))
            .toBeAbsent()
          yield* play.expect(Locator.testId("story-explorer-sovereign-feed")).toExist()
        })
    }
  }
})
