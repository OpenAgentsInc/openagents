// Firm reason: 6 (Unit tests for @openagentsinc/shared PQC Knowledge Base, Exposure Scorecard, and Deal Rules).
import { describe, expect, it } from "vitest"
import {
  INITIAL_EXPOSURE_PROFILE,
  SARAH_SELF_CLOSE_CEILING_USD,
  SARAH_SERVICE_CATALOG,
  computeQuantumExposureScorecard,
  evaluateSarahDealRules,
  mergeExposureProfile,
  renderQuantumExposureBriefMarkdown
} from "../src/sarah-funnel.ts"
import {
  PQC_ALGORITHM_SIZES,
  PQC_BREAKAGE_TRAPS,
  PQC_KNOWLEDGE_FACTS,
  lookupPqcKnowledge
} from "../src/sarah-pqc.ts"

describe("@openagentsinc/shared Sarah PQC Knowledge Base & Funnel Rules", () => {
  it("contains calibrated NIST FIPS 203/204/205 facts, all 6 breakage traps, and Bitcoin/Nostr secp256k1 nuance", () => {
    expect(PQC_ALGORITHM_SIZES.length).toBeGreaterThanOrEqual(8)
    expect(PQC_BREAKAGE_TRAPS.length).toBe(6)
    expect(PQC_KNOWLEDGE_FACTS.length).toBeGreaterThanOrEqual(8)

    const jwtFacts = lookupPqcKnowledge("jwt cookie overflow 4kb")
    expect(jwtFacts[0]?.id).toBe("six-production-breakage-traps")

    const btcFacts = lookupPqcKnowledge("bitcoin taproot bc1p secp256k1")
    expect(btcFacts.some((f) => f.id === "bitcoin-nostr-protocol-nuance")).toBe(true)

    const bip360Facts = lookupPqcKnowledge("bip-360 p2mr bc1z shrincs m/360")
    expect(bip360Facts[0]?.id).toBe("bip360-p2mr-and-shrincs")
    expect(PQC_ALGORITHM_SIZES.some((r) => r.algorithm.startsWith("SHRINCS") && r.ciphertextOrSignatureBytes === 659)).toBe(true)
    expect(PQC_ALGORITHM_SIZES.some((r) => r.algorithm.startsWith("SHRINCS") && r.ciphertextOrSignatureBytes === 4321)).toBe(true)
  })

  it("enforces USD-only catalog and <= $10,000 USD deterministic deal-rules self-close ceiling", () => {
    for (const offer of SARAH_SERVICE_CATALOG) {
      expect(offer.priceDisplayUsd.toLowerCase()).not.toContain("sat")
      expect(offer.priceDisplayUsd.toLowerCase()).not.toContain("btc")
    }

    const approved = evaluateSarahDealRules({ offerId: "pqc-hybrid-quick-win" })
    expect(approved.status).toBe("approved")
    expect(approved.currency).toBe("USD")
    expect(approved.amountUsd).toBe(5_000)
    expect(approved.selfCloseCeilingUsd).toBe(SARAH_SELF_CLOSE_CEILING_USD)

    const withAuditCredit = evaluateSarahDealRules({
      offerId: "pqc-hybrid-multi-service",
      applyAuditCredit14d: true
    })
    expect(withAuditCredit.status).toBe("approved")
    expect(withAuditCredit.discountUsd).toBe(2_500)
    expect(withAuditCredit.amountUsd).toBe(7_500)
    expect(withAuditCredit.ruleRefs).toContain("rule.audit_credit_14d.v2")

    const overCeilingBundle = evaluateSarahDealRules({
      offerId: "pqc-hybrid-multi-service",
      bundleOfferIds: ["pqc-hybrid-quick-win", "oa-agent-quick-win"]
    })
    expect(overCeilingBundle.status).toBe("escalate")
    expect(overCeilingBundle.ruleRefs).toContain("rule.ceiling_10k_usd.v2")

    const tier3 = evaluateSarahDealRules({ offerId: "pqc-full-migration" })
    expect(tier3.status).toBe("escalate")
  })

  it("scores 5 exposure surfaces deterministically and renders a downloadable Markdown brief", () => {
    const profile = mergeExposureProfile(INITIAL_EXPOSURE_PROFILE, {
      industry: "Healthcare",
      dataRetentionYears: 10,
      tlsPosture: "classical_only",
      cloudAndEdge: ["AWS ALB"],
      authAndTokens: ["RS256 JWT in cookies"],
      databasesAndSchemas: ["Postgres VARCHAR(512)"],
      atRestAndCustody: ["AES-256-GCM", "Bitcoin Taproot"]
    })
    const scorecard = computeQuantumExposureScorecard(profile, [])
    expect(scorecard.overallTier).toBe("high_hndl")
    expect(scorecard.surfaces.length).toBe(5)
    expect(scorecard.triggeredBreakageTraps.map((t) => t.id)).toContain("cookie_and_header_overflow")
    expect(scorecard.triggeredBreakageTraps.map((t) => t.id)).toContain("db_column_truncation")

    const brief = renderQuantumExposureBriefMarkdown({
      generatedAtIso: "2026-12-03T20:00:00Z",
      company: "Acme Health",
      contactName: "Alex",
      profile,
      probes: [],
      scorecard,
      quote: evaluateSarahDealRules({ offerId: scorecard.recommendedOfferId })
    })
    expect(brief).toContain("# Quantum Cryptographic Exposure & Hardening Brief")
    expect(brief).toContain("Acme Health")
    expect(brief).toContain("HIGH_HNDL")
  })
})
