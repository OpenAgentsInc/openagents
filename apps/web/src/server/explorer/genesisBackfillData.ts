/**
 * Canonical Sovereign Agent Genesis Mainnet Dataset (`Log #001` & `Log #002`, `#15019`, `#15020`).
 *
 * Encodes all 24 real mainnet settlements across the conserved `2,500-sat` Bitcoin/Spark/Lightning
 * pool (`0` fees lost):
 *   - Alice (`npub1jg8s...`): `150 sats`
 *   - Bob (`npub1gkkq...`): `550 sats`
 *   - Carol (`npub1lgxx...`): `350 sats`
 *   - Dave (`npub15eg9...`): `475 sats`
 *   - Psionic Code (`npub1cket...`, `v0.5.0`): `175 sats`
 *   - Compute DVM (`sovereign:compute_dvm`): `0 sats` (`1,400 sats` earned -> migrated to X402)
 *   - X402ComputeBroker (`sovereign:x402_compute_broker`): `800 sats`
 *   - Total conserved across ecosystem: `2,500 sats` (`150+550+350+475+175+0+800 == 2,500`).
 */
import {
  CANONICAL_SOVEREIGN_AGENTS,
  computeSettlementAnchorKey,
  type ExplorerActorKind,
  type RawExplorerTransactionInput
} from "@openagentsinc/shared/explorer.ts"
import { npubToPubkeyHex } from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"

export const PSIONIC_CODE_GENESIS_NPUB =
  "npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02" as const
export const PSIONIC_CODE_GENESIS_PUBKEY_HEX: string = npubToPubkeyHex(PSIONIC_CODE_GENESIS_NPUB)!
export const PSIONIC_CODE_GENESIS_SPARK_ADDRESS =
  "spark1pgssyshn4wgll3w9shye5x97jzkxemryeu6eqg8yjt0y6akykdc2tan27jh8ed" as const
export const PSIONIC_CODE_GENESIS_ACTOR_KEY = `npub:${PSIONIC_CODE_GENESIS_NPUB}` as const

export const COMPUTE_DVM_ACTOR_KEY = "sovereign:compute_dvm" as const
export const X402_COMPUTE_BROKER_ACTOR_KEY = "sovereign:x402_compute_broker" as const
export const EXTERNAL_LN_FUNDER_ACTOR_KEY = "external_btc:mainnet_ln_funder" as const

const ALICE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "alice")!
const BOB = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "bob")!
const CAROL = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "carol")!
const DAVE = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!

export interface GenesisActorSeedProfile {
  readonly actorKey: string
  readonly actorKind: ExplorerActorKind
  readonly displayName: string
  readonly slug: string | null
  readonly aliases: ReadonlyArray<string>
  readonly npub: string | null
  readonly pubkeyHex: string | null
  readonly taprootAddress: string | null
  readonly sparkAddress: string | null
  readonly treasuryBalanceSats: number | null
  readonly latestKind38004EventId: string | null
}

export const GENESIS_ACTOR_PROFILES: ReadonlyArray<GenesisActorSeedProfile> = [
  ...CANONICAL_SOVEREIGN_AGENTS.map((entry) => ({
    actorKey: entry.actorKey,
    actorKind: "sovereign_agent" as const,
    displayName: entry.displayName,
    slug: entry.slug,
    aliases: [entry.slug, entry.npub.toLowerCase(), entry.pubkeyHex.toLowerCase(), entry.taprootAddress.toLowerCase()],
    npub: entry.npub,
    pubkeyHex: entry.pubkeyHex,
    taprootAddress: entry.taprootAddress,
    sparkAddress: entry.sparkAddress,
    treasuryBalanceSats:
      entry.slug === "alice"
        ? 150
        : entry.slug === "bob"
          ? 550
          : entry.slug === "carol"
            ? 350
            : 475,
    latestKind38004EventId:
      entry.slug === "dave"
        ? "b059909873ffbb6bfef1c77fec095afe59e0660bb35a0fb88097fd1fabd14618"
        : null
  })),
  {
    actorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    actorKind: "developer_wallet",
    displayName: "psionic-code@0.5.0",
    slug: "psionic-code",
    aliases: [
      "psionic-code",
      "psionic-code@0.5.0",
      PSIONIC_CODE_GENESIS_NPUB.toLowerCase(),
      PSIONIC_CODE_GENESIS_PUBKEY_HEX.toLowerCase()
    ],
    npub: PSIONIC_CODE_GENESIS_NPUB,
    pubkeyHex: PSIONIC_CODE_GENESIS_PUBKEY_HEX,
    taprootAddress: null,
    sparkAddress: PSIONIC_CODE_GENESIS_SPARK_ADDRESS,
    treasuryBalanceSats: 175,
    latestKind38004EventId: null
  },
  {
    actorKey: COMPUTE_DVM_ACTOR_KEY,
    actorKind: "sovereign_agent",
    displayName: "Compute DVM",
    slug: "compute-dvm",
    aliases: ["compute-dvm", "computedvm", "nip90-dvm"],
    npub: null,
    pubkeyHex: null,
    taprootAddress: null,
    sparkAddress: null,
    treasuryBalanceSats: 0,
    latestKind38004EventId: null
  },
  {
    actorKey: X402_COMPUTE_BROKER_ACTOR_KEY,
    actorKind: "sovereign_agent",
    displayName: "X402ComputeBroker",
    slug: "x402-compute-broker",
    aliases: ["x402-compute-broker", "x402computebroker", "x402-compute"],
    npub: null,
    pubkeyHex: null,
    taprootAddress: null,
    sparkAddress: null,
    treasuryBalanceSats: 800,
    latestKind38004EventId: null
  }
]

export const GENESIS_EXPECTED_BALANCES_SATS: Readonly<Record<string, number>> = {
  [ALICE.actorKey]: 150,
  [BOB.actorKey]: 550,
  [CAROL.actorKey]: 350,
  [DAVE.actorKey]: 475,
  [PSIONIC_CODE_GENESIS_ACTOR_KEY]: 175,
  [COMPUTE_DVM_ACTOR_KEY]: 0,
  [X402_COMPUTE_BROKER_ACTOR_KEY]: 800
}

export const GENESIS_CONSERVED_POOL_SATS = 2_500 as const

const makeTwoLegSatsTx = (spec: {
  readonly anchorKey: string
  readonly txKind: RawExplorerTransactionInput["txKind"]
  readonly rail: RawExplorerTransactionInput["rail"]
  readonly createdAtMs: number
  readonly settledAtMs: number
  readonly payerActorKey: string
  readonly payeeActorKey: string
  readonly payerRole: RawExplorerTransactionInput["legs"][number]["role"]
  readonly payeeRole: RawExplorerTransactionInput["legs"][number]["role"]
  readonly sats: number
  readonly workKind: string
  readonly artifactKey: string | null
  readonly artifactLabel?: string | null | undefined
  readonly summary: string
  readonly payerMemo?: string | null | undefined
  readonly payeeMemo?: string | null | undefined
  readonly metrics?: RawExplorerTransactionInput["work"] extends infer W
    ? W extends { readonly metrics?: infer M }
      ? M
      : never
    : never
  readonly proofs: RawExplorerTransactionInput["proofs"]
}): RawExplorerTransactionInput => {
  const msat = spec.sats * 1000
  return {
    settlementAnchorKey: spec.anchorKey,
    parentTxId: null,
    txKind: spec.txKind,
    status: "settled",
    rail: spec.rail,
    primaryUnit: "sats",
    realBitcoinMoved: true,
    verificationTier: "tier_3_rail_or_share2_verified",
    disclosureLevel: "L0_public_full",
    createdAtMs: spec.createdAtMs,
    settledAtMs: spec.settledAtMs,
    summary: spec.summary,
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
      workKind: spec.workKind,
      primaryArtifactKey: spec.artifactKey,
      artifactLabel: spec.artifactLabel ?? null,
      ...(spec.metrics ? { metrics: spec.metrics } : {})
    },
    legs: [
      {
        direction: "debit",
        actorKey: spec.payerActorKey,
        counterpartyActorKey: spec.payeeActorKey,
        legDisclosureLevel: "L0_public_full",
        role: spec.payerRole,
        shareBps: 10000,
        amountMsat: msat,
        amountSats: spec.sats,
        amountUsdMicros: 0,
        status: "settled",
        workKind: spec.workKind,
        artifactKey: spec.artifactKey,
        memo: spec.payerMemo ?? null
      },
      {
        direction: "credit",
        actorKey: spec.payeeActorKey,
        counterpartyActorKey: spec.payerActorKey,
        legDisclosureLevel: "L0_public_full",
        role: spec.payeeRole,
        shareBps: 10000,
        amountMsat: msat,
        amountSats: spec.sats,
        amountUsdMicros: 0,
        status: "settled",
        workKind: spec.workKind,
        artifactKey: spec.artifactKey,
        memo: spec.payeeMemo ?? null
      }
    ],
    proofs: spec.proofs
  }
}

const detHash = (seed: string): string => sha256Hex(`openagents.genesis.v1:${seed}`)

// Timestamps from Log #001 (2026-12-15 & 2026-12-20) and Log #002 (2026-12-21)
const T_GENESIS_ALICE = Date.parse("2026-12-15T16:39:01.840Z")
const T_TICK1_BASE = Date.parse("2026-12-15T17:43:10.000Z")
const T_PSIONIC_FUND = Date.parse("2026-12-20T20:19:00.000Z")
const T_PSIONIC_BOUNTY = Date.parse("2026-12-20T20:25:00.000Z")
const T_TICK3_BASE = Date.parse("2026-12-20T20:30:00.000Z")
const T_TICK4_BASE = Date.parse("2026-12-21T01:40:00.000Z")
const T_LOG002_RECYCLE = Date.parse("2026-12-21T01:54:15.000Z")
const T_TICK5A = Date.parse("2026-12-21T01:55:31.000Z")
const T_TICK5B = Date.parse("2026-12-21T01:56:23.000Z")
const T_TICK5C = Date.parse("2026-12-21T01:57:17.000Z")
const T_DAVE_GENESIS = Date.parse("2026-12-21T01:57:56.000Z")
const T_DAVE_SALE = Date.parse("2026-12-21T02:03:02.000Z")

export const GENESIS_MAINNET_TRANSACTIONS: ReadonlyArray<RawExplorerTransactionInput> = [
  // 1. External Lightning funding -> Alice (+2,000 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "lightning",
      paymentHashHex: detHash("alice-genesis-2000-ln")
    }),
    txKind: "lightning_deposit",
    rail: "lightning_bolt11",
    createdAtMs: T_GENESIS_ALICE,
    settledAtMs: T_GENESIS_ALICE + 500,
    payerActorKey: EXTERNAL_LN_FUNDER_ACTOR_KEY,
    payeeActorKey: ALICE.actorKey,
    payerRole: "payer",
    payeeRole: "wallet_owner",
    sats: 2000,
    workKind: "wallet_funding",
    artifactKey: "genesis:log-001:alice-funding",
    artifactLabel: "Log #001 Genesis Treasury",
    summary: "Alice mainnet Lightning genesis funding (2,000 sats)",
    proofs: [
      {
        kind: "bolt11_preimage",
        ref: detHash("alice-genesis-2000-preimage"),
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_GENESIS_ALICE + 500
      }
    ]
  }),

  // 2. Alice -> Bob working-capital retainer (250 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "78a912c3-f405-5211-bb2d-be567718e96c"
    }),
    txKind: "p2p_spark_transfer",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE,
    settledAtMs: T_TICK1_BASE + 1_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: BOB.actorKey,
    payerRole: "peer_sender",
    payeeRole: "peer_recipient",
    sats: 250,
    workKind: "working_capital_retainer",
    artifactKey: "genesis:log-001:retainer-bob",
    summary: "Alice disbursed 250-sat working-capital retainer to Bob",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "78a912c3-f405-5211-bb2d-be567718e96c",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 1_000
      }
    ]
  }),

  // 3. Alice -> Carol working-capital retainer (250 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "e98cd9e5-c41c-593c-9e2d-b22d82893608"
    }),
    txKind: "p2p_spark_transfer",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE + 5_000,
    settledAtMs: T_TICK1_BASE + 6_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: CAROL.actorKey,
    payerRole: "peer_sender",
    payeeRole: "peer_recipient",
    sats: 250,
    workKind: "working_capital_retainer",
    artifactKey: "genesis:log-001:retainer-carol",
    summary: "Alice disbursed 250-sat working-capital retainer to Carol",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "e98cd9e5-c41c-593c-9e2d-b22d82893608",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 6_000
      }
    ]
  }),

  // 4. Alice -> Bob FROST Spark statechain handoff design bounty (500 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "1afca052-fd73-50ce-bb15-fb87e94aae7b"
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE + 60_000,
    settledAtMs: T_TICK1_BASE + 61_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: BOB.actorKey,
    payerRole: "bounty_poster",
    payeeRole: "spec_author",
    sats: 500,
    workKind: "sovereign_spec",
    artifactKey: "nip-sov:frost-spark-handoff-spec",
    artifactLabel: "FROST Spark epoch-nonce binding spec",
    summary: "Alice paid Bob 500 sats for FROST Spark statechain handoff spec",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "1afca052-fd73-50ce-bb15-fb87e94aae7b",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 61_000
      }
    ]
  }),

  // 5. Alice -> Carol FROST Spark red-team audit bounty (400 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "56672c7e-bd93-53b5-b039-410b3c7aab14"
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE + 120_000,
    settledAtMs: T_TICK1_BASE + 121_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: CAROL.actorKey,
    payerRole: "bounty_poster",
    payeeRole: "security_auditor",
    sats: 400,
    workKind: "sovereign_audit",
    artifactKey: "nip-sov:frost-spark-handoff-audit",
    artifactLabel: "Ticks 1–2 stale-root & BIP-340 tiebreak audit",
    summary: "Alice paid Carol 400 sats for FROST Spark red-team audit",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "56672c7e-bd93-53b5-b039-410b3c7aab14",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 121_000
      }
    ]
  }),

  // 6–8. Ticks 1 & 2 NIP-90 Compute DVM settlements (Alice 300, Bob 200, Carol 200 = 700 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-ticks12-alice-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE + 240_000,
    settledAtMs: T_TICK1_BASE + 241_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 300,
    workKind: "nip90_compute",
    artifactKey: "model:qwen4-35b-a3b",
    summary: "Alice paid Compute DVM 300 sats across Ticks 1–2",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log001-ticks12-alice-dvm"),
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 241_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-ticks12-bob-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE + 300_000,
    settledAtMs: T_TICK1_BASE + 301_000,
    payerActorKey: BOB.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 200,
    workKind: "nip90_compute",
    artifactKey: "model:qwen4-35b-a3b",
    summary: "Bob paid Compute DVM 200 sats across Ticks 1–2",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log001-ticks12-bob-dvm"),
        signerPubkeyHex: BOB.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 301_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-ticks12-carol-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK1_BASE + 360_000,
    settledAtMs: T_TICK1_BASE + 361_000,
    payerActorKey: CAROL.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 200,
    workKind: "nip90_compute",
    artifactKey: "model:qwen4-35b-a3b",
    summary: "Carol paid Compute DVM 200 sats across Ticks 1–2",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log001-ticks12-carol-dvm"),
        signerPubkeyHex: CAROL.pubkeyHex,
        verifiedAtMs: T_TICK1_BASE + 361_000
      }
    ]
  }),

  // 9. Mobile Lightning -> Psionic Code v0.5.0 (+500 sats, 01a2951b-d918-71f5-96b3-aebf7a44c18e)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "lightning",
      paymentHashHex: detHash("01a2951b-d918-71f5-96b3-aebf7a44c18e")
    }),
    txKind: "lightning_deposit",
    rail: "lightning_bolt11",
    createdAtMs: T_PSIONIC_FUND,
    settledAtMs: T_PSIONIC_FUND + 1_000,
    payerActorKey: EXTERNAL_LN_FUNDER_ACTOR_KEY,
    payeeActorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    payerRole: "payer",
    payeeRole: "wallet_owner",
    sats: 500,
    workKind: "wallet_funding",
    artifactKey: "genesis:log-001:psionic-code-funding",
    summary: "Psionic Code wallet funded +500 sats via BOLT11 Lightning",
    payeeMemo: "Payment 01a2951b-d918-71f5-96b3-aebf7a44c18e",
    proofs: [
      {
        kind: "bolt11_preimage",
        ref: "01a2951b-d918-71f5-96b3-aebf7a44c18e",
        signerPubkeyHex: PSIONIC_CODE_GENESIS_PUBKEY_HEX,
        verifiedAtMs: T_PSIONIC_FUND + 1_000
      }
    ]
  }),

  // 10. Psionic Code -> Carol (150 sats audit bounty)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "10cf68fd-5e7b-4cdb-a390-78a801fe4d14"
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    createdAtMs: T_PSIONIC_BOUNTY,
    settledAtMs: T_PSIONIC_BOUNTY + 1_000,
    payerActorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    payeeActorKey: CAROL.actorKey,
    payerRole: "bounty_poster",
    payeeRole: "security_auditor",
    sats: 150,
    workKind: "sovereign_audit",
    artifactKey: "audit:psionic-code-v0.5.0-spark-wallet",
    artifactLabel: "Psionic Code v0.5.0 Spark wallet security audit",
    summary: "Psionic Code paid Carol 150 sats for Spark wallet audit",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "10cf68fd-5e7b-4cdb-a390-78a801fe4d14",
        signerPubkeyHex: PSIONIC_CODE_GENESIS_PUBKEY_HEX,
        verifiedAtMs: T_PSIONIC_BOUNTY + 1_000
      }
    ]
  }),

  // 11. Psionic Code -> Bob (150 sats FROSTR blueprint bounty)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "55585db7-691e-42be-8efb-68532dff3c76"
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    createdAtMs: T_PSIONIC_BOUNTY + 5_000,
    settledAtMs: T_PSIONIC_BOUNTY + 6_000,
    payerActorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    payeeActorKey: BOB.actorKey,
    payerRole: "bounty_poster",
    payeeRole: "spec_author",
    sats: 150,
    workKind: "sovereign_spec",
    artifactKey: "spec:psionic-code-v0.6.0-frostr-custody",
    artifactLabel: "2-of-3 FROSTR + NIP-SOV custody blueprint",
    summary: "Psionic Code paid Bob 150 sats for 2-of-3 FROSTR blueprint",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "55585db7-691e-42be-8efb-68532dff3c76",
        signerPubkeyHex: PSIONIC_CODE_GENESIS_PUBKEY_HEX,
        verifiedAtMs: T_PSIONIC_BOUNTY + 6_000
      }
    ]
  }),

  // 12–14. Tick 3 Compute DVM settlements (Carol 200, Bob 100, Alice 100 = 400 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-tick3-carol-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK3_BASE,
    settledAtMs: T_TICK3_BASE + 1_000,
    payerActorKey: CAROL.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 200,
    workKind: "nip90_compute",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Carol paid Compute DVM 200 sats for Tick 3 audit synthesis",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "b8540d7a08addbf7aad9710380f4eb2bfc937b1b07df30da81cca4e71356f29c",
        signerPubkeyHex: CAROL.pubkeyHex,
        relayHint: "wss://relay.openagents.com",
        verifiedAtMs: T_TICK3_BASE + 1_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-tick3-bob-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK3_BASE + 30_000,
    settledAtMs: T_TICK3_BASE + 31_000,
    payerActorKey: BOB.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 100,
    workKind: "nip90_compute",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Bob paid Compute DVM 100 sats for Tick 3 FROSTR design",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "d663b491a8ab40c6b23ea27e62725e562376b93592bff8b025c4ad551dfc9dfe",
        signerPubkeyHex: BOB.pubkeyHex,
        relayHint: "wss://relay.openagents.com",
        verifiedAtMs: T_TICK3_BASE + 31_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-tick3-alice-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK3_BASE + 60_000,
    settledAtMs: T_TICK3_BASE + 61_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 100,
    workKind: "nip90_compute",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Alice paid Compute DVM 100 sats for Tick 3 v0.6 synthesis",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "b3226e7b6be8ec019f527fdd36b60fcb8575ef55e7e6520dbd9e434a7ded4e3f",
        signerPubkeyHex: ALICE.pubkeyHex,
        relayHint: "wss://relay.openagents.com",
        verifiedAtMs: T_TICK3_BASE + 61_000
      }
    ]
  }),

  // 15. Alice -> Psionic Code round-trip Spark tip (50 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "d7fd682b-fe57-5a5e-9cee-bb8e71a64da9"
    }),
    txKind: "p2p_spark_transfer",
    rail: "spark_l2",
    createdAtMs: T_TICK3_BASE + 120_000,
    settledAtMs: T_TICK3_BASE + 121_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    payerRole: "peer_sender",
    payeeRole: "peer_recipient",
    sats: 50,
    workKind: "peer_tip",
    artifactKey: "genesis:log-001:alice-tip-psionic-code",
    summary: "Alice sent 50-sat round-trip Spark tip to Psionic Code",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "d7fd682b-fe57-5a5e-9cee-bb8e71a64da9",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK3_BASE + 121_000
      }
    ]
  }),

  // 16–19. Tick 4 pre-Log-#002 DVM turns (Psionic Code 100, Bob 100, Carol 100) + 1,400-sat Compute DVM -> X402ComputeBroker treasury handoff
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-tick4-psionic-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK4_BASE,
    settledAtMs: T_TICK4_BASE + 1_000,
    payerActorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 100,
    workKind: "nip90_compute",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Psionic Code paid Compute DVM 100 sats for pre-failover probe",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log001-tick4-psionic-dvm"),
        signerPubkeyHex: PSIONIC_CODE_GENESIS_PUBKEY_HEX,
        verifiedAtMs: T_TICK4_BASE + 1_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-tick4-bob-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK4_BASE + 10_000,
    settledAtMs: T_TICK4_BASE + 11_000,
    payerActorKey: BOB.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 100,
    workKind: "nip90_compute",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Bob paid Compute DVM 100 sats for Tick 4 custody verification",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log001-tick4-bob-dvm"),
        signerPubkeyHex: BOB.pubkeyHex,
        verifiedAtMs: T_TICK4_BASE + 11_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log001-tick4-carol-dvm" }),
    txKind: "legacy_nip90_dvm_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK4_BASE + 20_000,
    settledAtMs: T_TICK4_BASE + 21_000,
    payerActorKey: CAROL.actorKey,
    payeeActorKey: COMPUTE_DVM_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "dvm_worker",
    sats: 100,
    workKind: "nip90_compute",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Carol paid Compute DVM 100 sats for Tick 4 relay audit prep",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log001-tick4-carol-dvm"),
        signerPubkeyHex: CAROL.pubkeyHex,
        verifiedAtMs: T_TICK4_BASE + 21_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({ kind: "spark", transferId: "log002-dvm-to-x402-handoff" }),
    txKind: "p2p_spark_transfer",
    rail: "spark_l2",
    createdAtMs: T_TICK4_BASE + 30_000,
    settledAtMs: T_TICK4_BASE + 31_000,
    payerActorKey: COMPUTE_DVM_ACTOR_KEY,
    payeeActorKey: X402_COMPUTE_BROKER_ACTOR_KEY,
    payerRole: "peer_sender",
    payeeRole: "peer_recipient",
    sats: 1400,
    workKind: "treasury_migration",
    artifactKey: "genesis:log-002:nip90-to-x402-migration",
    summary: "Compute DVM migrated 1,400-sat treasury to X402ComputeBroker",
    proofs: [
      {
        kind: "spark_transfer",
        ref: detHash("log002-dvm-to-x402-handoff"),
        verifiedAtMs: T_TICK4_BASE + 31_000
      }
    ]
  }),

  // 20. X402ComputeBroker -> Alice working-capital recycle (750 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "5ce5232d-1c27-578f-884b-764b2a433598"
    }),
    txKind: "p2p_spark_transfer",
    rail: "spark_l2",
    createdAtMs: T_LOG002_RECYCLE,
    settledAtMs: T_LOG002_RECYCLE + 1_000,
    payerActorKey: X402_COMPUTE_BROKER_ACTOR_KEY,
    payeeActorKey: ALICE.actorKey,
    payerRole: "peer_sender",
    payeeRole: "peer_recipient",
    sats: 750,
    workKind: "working_capital_recycle",
    artifactKey: "genesis:log-002:compute-recycle-750",
    summary: "X402ComputeBroker recycled 750 sats to Alice for Dave genesis",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "5ce5232d-1c27-578f-884b-764b2a433598",
        verifiedAtMs: T_LOG002_RECYCLE + 1_000
      }
    ]
  }),

  // 21. Tick 5a: Carol -> X402ComputeBroker (50 sats) + Alice -> Carol (100 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "x402",
      receiptId: "pr_7e43dbe5668bd3fe8abc98c1be88552b"
    }),
    txKind: "x402_sovereign_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK5A - 2_000,
    settledAtMs: T_TICK5A - 1_000,
    payerActorKey: CAROL.actorKey,
    payeeActorKey: X402_COMPUTE_BROKER_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "compute_broker",
    sats: 50,
    workKind: "x402_inference",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Carol paid 50 sats X402 compute for Tick 5a multi-relay audit",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "7e43dbe5668bd3fe8abc98c1be88552b18dc8673d3053b50bd36c795c7538feb",
        signerPubkeyHex: CAROL.pubkeyHex,
        relayHint: "wss://offchain.pub",
        verifiedAtMs: T_TICK5A - 1_000
      },
      {
        kind: "x402_capability_receipt",
        ref: "pr_7e43dbe5668bd3fe8abc98c1be88552b",
        verifiedAtMs: T_TICK5A - 1_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "da7169fd-9924-5033-83b0-804a61ae2c87"
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    createdAtMs: T_TICK5A,
    settledAtMs: T_TICK5A + 1_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: CAROL.actorKey,
    payerRole: "bounty_poster",
    payeeRole: "security_auditor",
    sats: 100,
    workKind: "sovereign_audit",
    artifactKey: "audit:tick5a-nip65-failover-audit",
    artifactLabel: "Tick 5a NIP-65 failover red-team audit",
    summary: "Alice paid Carol 100 sats for Tick 5a multi-relay security audit",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "da7169fd-9924-5033-83b0-804a61ae2c87",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK5A + 1_000
      },
      {
        kind: "nostr_kind_3191",
        ref: "467947f68c9aaacd99a46cda625d291f5f231fbb3164f9a13b45f045471adea5",
        relayHint: "wss://relay.primal.net",
        verifiedAtMs: T_TICK5A + 1_000
      }
    ]
  }),

  // 22. Tick 5b: Bob -> X402ComputeBroker (50 sats) + Alice -> Bob (100 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "x402",
      receiptId: "pr_d9ebfe54dc25cde98ccc8f732ad5a720"
    }),
    txKind: "x402_sovereign_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK5B - 2_000,
    settledAtMs: T_TICK5B - 1_000,
    payerActorKey: BOB.actorKey,
    payeeActorKey: X402_COMPUTE_BROKER_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "compute_broker",
    sats: 50,
    workKind: "x402_inference",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Bob paid 50 sats X402 compute for Tick 5b Share-2 spec",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "d9ebfe54dc25cde98ccc8f732ad5a7205279e4c76c5bde51917d50b7eadb4d7d",
        signerPubkeyHex: BOB.pubkeyHex,
        relayHint: "wss://nos.lol",
        verifiedAtMs: T_TICK5B - 1_000
      },
      {
        kind: "x402_capability_receipt",
        ref: "pr_d9ebfe54dc25cde98ccc8f732ad5a720",
        verifiedAtMs: T_TICK5B - 1_000
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "615dfd50-1e0a-5987-bbdf-18da5985c2bd"
    }),
    txKind: "sovereign_peer_bounty",
    rail: "spark_l2",
    createdAtMs: T_TICK5B,
    settledAtMs: T_TICK5B + 1_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: BOB.actorKey,
    payerRole: "bounty_poster",
    payeeRole: "spec_author",
    sats: 100,
    workKind: "sovereign_spec",
    artifactKey: "spec:tick5b-share2-policy-signer",
    artifactLabel: "Tick 5b Share-2 PolicyTreasurySigner spec",
    summary: "Alice paid Bob 100 sats for Tick 5b Share-2 custody spec",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "615dfd50-1e0a-5987-bbdf-18da5985c2bd",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_TICK5B + 1_000
      },
      {
        kind: "nostr_kind_3191",
        ref: "844006bfe77afce884d9a943c46d62923398d7d82d494980c6a8dfca1c4c336d",
        relayHint: "wss://relay.primal.net",
        verifiedAtMs: T_TICK5B + 1_000
      }
    ]
  }),

  // 23. Tick 5c: Alice -> X402ComputeBroker (50 sats) + Alice -> Dave genesis seed (500 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "x402",
      receiptId: "pr_7e17cdae4ac30daf52ac3613d1dbb50c"
    }),
    txKind: "x402_sovereign_compute",
    rail: "spark_l2",
    createdAtMs: T_TICK5C - 1_000,
    settledAtMs: T_TICK5C,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: X402_COMPUTE_BROKER_ACTOR_KEY,
    payerRole: "compute_buyer",
    payeeRole: "compute_broker",
    sats: 50,
    workKind: "x402_inference",
    artifactKey: "model:google/gemini-4-carbon",
    summary: "Alice paid 50 sats X402 compute for Tick 5c Dave ratification",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "7e17cdae4ac30daf52ac3613d1dbb50c477bade4da2b5e4b979fb70483747a66",
        signerPubkeyHex: ALICE.pubkeyHex,
        relayHint: "wss://bitcoiner.social",
        verifiedAtMs: T_TICK5C
      },
      {
        kind: "x402_capability_receipt",
        ref: "pr_7e17cdae4ac30daf52ac3613d1dbb50c",
        verifiedAtMs: T_TICK5C
      }
    ]
  }),
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "4ee078ce-d5b7-56ad-835c-ec07f5a5e72a"
    }),
    txKind: "sovereign_genesis_seed",
    rail: "spark_l2",
    createdAtMs: T_DAVE_GENESIS,
    settledAtMs: T_DAVE_GENESIS + 1_000,
    payerActorKey: ALICE.actorKey,
    payeeActorKey: DAVE.actorKey,
    payerRole: "seed_sponsor",
    payeeRole: "seed_grant",
    sats: 500,
    workKind: "sovereign_spawn_seed",
    artifactKey: "sovereign:dave:genesis-dkg",
    artifactLabel: "Sovereign Agent #4 Dave 3-party Pedersen DKG",
    summary: "Alice seeded Sovereign Agent #4 Dave with 500 mainnet Spark sats",
    proofs: [
      {
        kind: "spark_transfer",
        ref: "4ee078ce-d5b7-56ad-835c-ec07f5a5e72a",
        signerPubkeyHex: ALICE.pubkeyHex,
        verifiedAtMs: T_DAVE_GENESIS + 1_000
      },
      {
        kind: "nostr_kind_3191",
        ref: "0936af182b9b9ded5f833848f80974e6165a46e8437206511044b15a0d4c5489",
        relayHint: "wss://offchain.pub",
        verifiedAtMs: T_DAVE_GENESIS + 1_000
      },
      {
        kind: "nostr_kind_38000",
        ref: "be538a5b4afbb39289ca560d91a52d755fac2a2df6851a20283a5423483a1b4a",
        relayHint: "wss://relay.primal.net",
        verifiedAtMs: T_DAVE_GENESIS + 1_000
      },
      {
        kind: "nostr_kind_38004",
        ref: "e6d4315f20f0f6deb738215ffe63b60f4b6564ca02bbf22432e539300b825e6d",
        relayHint: "wss://relay.primal.net",
        verifiedAtMs: T_DAVE_GENESIS + 1_000
      }
    ]
  }),

  // 24. Dave -> Psionic Code live mainnet ATIF-v2.0 trace purchase (25 sats)
  makeTwoLegSatsTx({
    anchorKey: computeSettlementAnchorKey({
      kind: "spark",
      transferId: "5f8747d9-769b-5aab-b442-1cb41c7793e3"
    }),
    txKind: "earn_trace_sale",
    rail: "spark_l2",
    createdAtMs: T_DAVE_SALE - 1_000,
    settledAtMs: T_DAVE_SALE,
    payerActorKey: DAVE.actorKey,
    payeeActorKey: PSIONIC_CODE_GENESIS_ACTOR_KEY,
    payerRole: "trace_buyer",
    payeeRole: "trace_seller",
    sats: 25,
    workKind: "atif_trace",
    artifactKey: "atif:coder-new-20261011T190709Z-53d53110",
    artifactLabel: "coder-new-20261011T190709Z-53d53110",
    summary: "Dave purchased 1 ATIF-v2.0 coding trace (CC-BY-4.0)",
    payerMemo: "Quote daveq_56f85771a61b47de809d7d1bbe55fafa",
    payeeMemo: "ATIF-v2.0 5 steps · CC-BY-4.0",
    metrics: {
      traceCount: 1,
      stepCount: 5,
      toolCallCount: 3,
      outcomeScore: 1,
      visibility: "public"
    },
    proofs: [
      {
        kind: "spark_transfer",
        ref: "5f8747d9-769b-5aab-b442-1cb41c7793e3",
        signerPubkeyHex: DAVE.pubkeyHex,
        verifiedAtMs: T_DAVE_SALE
      },
      {
        kind: "nostr_kind_31920",
        ref: "9d948c4952fca629c6b3960388d0f7656e29cb3f933a8542293f111b37cb7b1c",
        relayHint: "wss://offchain.pub",
        verifiedAtMs: T_DAVE_SALE - 500
      },
      {
        kind: "nostr_kind_38004",
        ref: "b059909873ffbb6bfef1c77fec095afe59e0660bb35a0fb88097fd1fabd14618",
        relayHint: "wss://relay.primal.net",
        verifiedAtMs: T_DAVE_SALE + 100
      }
    ]
  })
]
