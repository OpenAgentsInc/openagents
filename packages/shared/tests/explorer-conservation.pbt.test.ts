// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14321)
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { describe, expect, it } from "vitest"
import { normalizeSparkTransferId } from "../src/trace-broker.ts"
import {
  CANONICAL_SOVEREIGN_AGENTS,
  canPublishExplorerL3Rollup,
  computeExplorerPairKey,
  computeSettlementAnchorKey,
  ExplorerConservationError,
  EXPLORER_MIN_K_ANONYMITY,
  mergeExplorerVerificationTiers,
  projectForPublicExplorer,
  resolveKnownSovereignAgent,
  scrubExplorerText,
  verifyExplorerConservation
} from "../src/explorer.ts"

describe("OpenAgents Explorer foundation schemas, conservation & L0..L3 projection (#15018)", () => {
  propTest(
    "exact integer msat and usd_micros conservation accepts balanced splits and rejects +/-1 perturbations",
    property(
      gen.int({ min: 1, max: 500_000 }),
      gen.int({ min: 0, max: 10_000 }),
      gen.int({ min: 0, max: 10_000 }),
      gen.int({ min: 0, max: 999 }),
      gen.int({ min: 0, max: 250_000 }),
      (payeesMsat, feeMsat, refundMsat, dustMsat, usdPayees) => {
        const grossInMsat = payeesMsat + feeMsat + refundMsat + dustMsat
        const grossInUsd = usdPayees + 100
        const base = {
          grossInMsat,
          settledPayeesMsat: payeesMsat,
          feeMsat,
          buyerRefundMsat: refundMsat,
          carriedForwardMsat: dustMsat,
          grossInUsdMicros: grossInUsd,
          settledPayeesUsdMicros: usdPayees,
          feeUsdMicros: 100,
          buyerRefundUsdMicros: 0,
          realBitcoinMoved: true,
          hasRailProof: true,
          settledAtMs: 1_797_818_582_000,
          isSovereignOrPoolLeg: false,
          requestedDisclosure: "L0_public_full" as const,
          isStrikeVerdict: false,
          nonValidatorSettledMsat: payeesMsat
        }
        expect(verifyExplorerConservation(base).ok).toBe(true)

        const plusOneMsat = verifyExplorerConservation({ ...base, grossInMsat: grossInMsat + 1 })
        expect(plusOneMsat.ok).toBe(false)
        if (!plusOneMsat.ok) expect(plusOneMsat.error.code).toBe("msat_conservation_mismatch")

        const minusOneUsd = verifyExplorerConservation({
          ...base,
          grossInUsdMicros: grossInUsd - 1
        })
        expect(minusOneUsd.ok).toBe(false)
        if (!minusOneUsd.ok) expect(minusOneUsd.error.code).toBe("usd_conservation_mismatch")
      }
    )
  )

  propTest(
    "computeSettlementAnchorKey and mergeExplorerVerificationTiers are permutation-invariant across sender & receiver arrivals",
    property(
      gen.stringOf(gen.constantFrom(..."abcdef0123456789-"), { minLength: 4, maxLength: 32 }),
      (rawTransferSeed) => {
        const normalizedUuid = normalizeSparkTransferId(rawTransferSeed)
        const a1 = computeSettlementAnchorKey({ kind: "spark", transferId: rawTransferSeed })
        const a2 = computeSettlementAnchorKey({
          kind: "spark",
          transferId: `  ${normalizedUuid.toUpperCase()}  `
        })
        expect(a1).toBe(a2)

        const senderFirst = mergeExplorerVerificationTiers({
          existingTier: mergeExplorerVerificationTiers({ hasSenderSig: true }),
          hasSenderSig: true,
          hasRecipientSig: true
        })
        const recipientFirst = mergeExplorerVerificationTiers({
          existingTier: mergeExplorerVerificationTiers({ hasRecipientSig: true }),
          hasSenderSig: true,
          hasRecipientSig: true
        })
        expect(senderFirst).toBe("tier_2_bilateral_or_gateway_verified")
        expect(recipientFirst).toBe(senderFirst)
      }
    )
  )

  it("enforces Sovereign Transparency Floor on Alice/Bob/Carol/Dave while allowing asymmetric L1/L2 human seller masking", () => {
    const dave = resolveKnownSovereignAgent("dave")!
    expect(dave.displayName).toBe("Dave")
    expect(CANONICAL_SOVEREIGN_AGENTS).toHaveLength(4)

    const baseSale = {
      settlementAnchorKey: "spark:5f8747d9-769b-5aab-b442-1cb41c7793e3",
      txKind: "earn_trace_sale" as const,
      status: "settled" as const,
      rail: "spark_l2" as const,
      primaryUnit: "sats" as const,
      realBitcoinMoved: true,
      verificationTier: "tier_3_rail_or_share2_verified" as const,
      createdAtMs: 1_797_818_581_000,
      settledAtMs: 1_797_818_582_000,
      summary: "Dave purchased 1 ATIF-v2.0 trace",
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
        workKind: "atif_trace",
        primaryArtifactKey: "atif:secret-repo-session-53d53110",
        artifactLabel: "private-client-monorepo"
      },
      legs: [
        {
          direction: "debit" as const,
          actorKey: dave.actorKey,
          counterpartyActorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
          legDisclosureLevel: "L0_public_full" as const,
          role: "trace_buyer" as const,
          shareBps: 10_000,
          amountMsat: 40_000,
          amountSats: 40,
          amountUsdMicros: 0,
          status: "settled" as const,
          workKind: "atif_trace",
          artifactKey: "atif:secret-repo-session-53d53110"
        },
        {
          direction: "credit" as const,
          actorKey: "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
          counterpartyActorKey: dave.actorKey,
          legDisclosureLevel: "L2_public_redacted" as const,
          role: "trace_seller" as const,
          shareBps: 10_000,
          amountMsat: 40_000,
          amountSats: 40,
          amountUsdMicros: 0,
          status: "settled" as const,
          workKind: "atif_trace",
          artifactKey: "atif:secret-repo-session-53d53110",
          memo: "private customer session"
        }
      ],
      proofs: [
        {
          kind: "spark_transfer" as const,
          ref: "5f8747d9-769b-5aab-b442-1cb41c7793e3",
          verifiedAtMs: 1_797_818_582_000
        }
      ]
    }

    const projected = projectForPublicExplorer(baseSale, { blindSaltSecret: "test-salt" })
    expect(projected.publicTx.isPublicRowVisible).toBe(true)
    expect(projected.publicTx.disclosureLevel).toBe("L2_public_redacted")
    // Dave's leg stays L0_public_full with exact -40 sats!
    expect(projected.publicTx.legs[0]!.actorKey).toBe(dave.actorKey)
    expect(projected.publicTx.legs[0]!.amountSats).toBe(40)
    expect(projected.publicTx.legs[0]!.counterpartyActorKey).toBe("redacted")
    // Human seller's leg is L2 redacted (no npub, no artifactKey, no memo), while keeping +40 sats conservation with Dave:
    expect(projected.publicTx.legs[1]!.actorKey).toBe("redacted")
    expect(projected.publicTx.legs[1]!.artifactKey).toBeNull()
    expect(projected.publicTx.legs[1]!.memo).toBeNull()
    expect(projected.publicTx.legs[1]!.amountSats).toBe(40)
    expect(computeExplorerPairKey(projected.publicTx.legs[0]!.actorKey, projected.publicTx.legs[1]!.actorKey)).toBeNull()
    expect(projected.sealedMeta).not.toBeNull()
    expect(projected.sealedMeta!.rawActorKeys).toContain(
      "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02"
    )

    // Attempting to downgrade Dave's leg below L0 throws ExplorerConservationError:
    expect(() =>
      projectForPublicExplorer({
        ...baseSale,
        legs: [{ ...baseSale.legs[0]!, legDisclosureLevel: "L1_public_pseudonymous" }, baseSale.legs[1]!]
      })
    ).toThrow(ExplorerConservationError)
  })

  it("enforces L3_aggregate_only row hiding + k >= 5 closed-epoch rollup gate and scrubs secrets", () => {
    const l3Projected = projectForPublicExplorer({
      settlementAnchorKey: "oa_credit:entry_zdr_001",
      txKind: "cloud_inference_or_sponsored_turn",
      status: "settled",
      rail: "oa_usd_credits",
      primaryUnit: "usd_micros",
      realBitcoinMoved: false,
      verificationTier: "tier_2_bilateral_or_gateway_verified",
      disclosureLevel: "L3_aggregate_only",
      createdAtMs: 1_797_818_000_000,
      settledAtMs: 1_797_818_001_000,
      summary: "ZDR turn by alice@corp.example",
      conservation: {
        grossInMsat: 0,
        settledPayeesMsat: 0,
        feeMsat: 0,
        buyerRefundMsat: 0,
        carriedForwardMsat: 0,
        grossInUsdMicros: 42_000,
        settledPayeesUsdMicros: 42_000,
        feeUsdMicros: 0,
        buyerRefundUsdMicros: 0,
        conserved: true
      },
      work: {
        workKind: "inference",
        primaryArtifactKey: "model:google/gemini-4-carbon",
        artifactLabel: "gemini-4-carbon"
      },
      legs: [
        {
          direction: "debit",
          actorKey: "acct:acct_zdr_tenant",
          counterpartyActorKey: "acct:oa_gateway",
          role: "compute_buyer",
          shareBps: 10_000,
          amountMsat: 0,
          amountSats: 0,
          amountUsdMicros: 42_000,
          status: "settled",
          workKind: "inference",
          artifactKey: "model:google/gemini-4-carbon"
        }
      ],
      proofs: [{ kind: "oa_credit_ledger_entry", ref: "entry_zdr_001", verifiedAtMs: 1_797_818_001_000 }]
    })

    expect(l3Projected.isPrivateRollupOnly).toBe(true)
    expect(l3Projected.publicTx.isPublicRowVisible).toBe(false)
    expect(l3Projected.publicTx.legs).toHaveLength(0)
    expect(l3Projected.publicTx.conservation).toBeNull()
    expect(l3Projected.publicTx.amountBand).toBe("$0.01–$0.10")

    expect(canPublishExplorerL3Rollup(EXPLORER_MIN_K_ANONYMITY - 1, 1_000, 2_000)).toBe(false)
    expect(canPublishExplorerL3Rollup(EXPLORER_MIN_K_ANONYMITY, 2_000, 1_999)).toBe(false)
    expect(canPublishExplorerL3Rollup(EXPLORER_MIN_K_ANONYMITY, 2_000, 2_000)).toBe(true)

    const dirty =
      "Paid lnbc250n1p3abcxyz987654321 from /Users/alice/secret.txt email dev@example.com key oa_sk_1234567890abcdef123456 nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq"
    const scrubbed = scrubExplorerText(dirty, 200)
    expect(scrubbed).not.toContain("lnbc")
    expect(scrubbed).not.toContain("/Users/alice")
    expect(scrubbed).not.toContain("dev@example.com")
    expect(scrubbed).not.toContain("oa_sk_")
    expect(scrubbed).not.toContain("nsec1")
  })
})
