import { describe, expect, it } from "vitest"
import {
  INITIAL_EXPOSURE_PROFILE,
  SARAH_EMPLOYEE_CARD,
  SARAH_SELF_CLOSE_CEILING_USD,
  SARAH_SERVICE_CATALOG,
  computeQuantumExposureScorecard,
  evaluateSarahDealRules,
  mergeExposureProfile,
  renderQuantumExposureBriefMarkdown
} from "@openagentsinc/shared/sarah-funnel.ts"
import {
  PQC_ALGORITHM_SIZES,
  PQC_BREAKAGE_TRAPS,
  lookupPqcKnowledge
} from "@openagentsinc/shared/sarah-pqc.ts"

describe("Sarah PQC Knowledge Base, Exposure Scorecard & Deal Engine", () => {
  it("scores casual stack descriptions across all 5 exposure surfaces and triggers 4KB cookie & DB traps", () => {
    const profile = mergeExposureProfile(INITIAL_EXPOSURE_PROFILE, {
      industry: "healthcare SaaS",
      dataRetentionYears: 10,
      cloudAndEdge: ["AWS ALB", "nginx"],
      authAndTokens: ["RS256 JWT in cookies"],
      databasesAndSchemas: ["Postgres VARCHAR(255) public keys"],
      languagesAndRuntimes: ["Go", "TypeScript"],
      signedArtifacts: ["Electron macOS auto-updater"],
      atRestAndCustody: ["AES-256-GCM"],
      complianceRegimes: ["HIPAA", "SOC 2"]
    })

    const scorecard = computeQuantumExposureScorecard(profile, [
      {
        domain: "api.example-health.com",
        checkedAtIso: "2026-12-03T18:00:00Z",
        reachable: true,
        tlsVersion: "TLSv1.3",
        cipherSuite: "TLS_AES_256_GCM_SHA384",
        negotiatedGroup: "X25519",
        pqReady: false,
        latencyMs: 42,
        summary: "Classical X25519 key exchange only.",
        error: null
      }
    ])

    expect(scorecard.overallTier).toBe("high_hndl")
    expect(scorecard.completenessPct).toBe(100)
    expect(scorecard.surfaces).toHaveLength(5)
    expect(scorecard.surfaces.find((s) => s.id === "transit_hndl")?.severity).toBe("urgent")
    expect(scorecard.surfaces.find((s) => s.id === "auth_tokens")?.severity).toBe("action_needed")
    expect(scorecard.surfaces.find((s) => s.id === "at_rest_and_boundaries")?.severity).toBe("safe")
    expect(scorecard.triggeredBreakageTraps.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        "cookie_and_header_overflow",
        "db_column_truncation",
        "tls_clienthello_middleboxes",
        "fixed_length_wire_structs"
      ])
    )
    expect(scorecard.recommendedOfferId).toBe("pqc-hybrid-multi-service")

    const brief = renderQuantumExposureBriefMarkdown({
      generatedAtIso: "2026-12-03T18:00:00Z",
      company: "Example Health",
      contactName: "Alex",
      profile,
      probes: [
        {
          domain: "api.example-health.com",
          checkedAtIso: "2026-12-03T18:00:00Z",
          reachable: true,
          tlsVersion: "TLSv1.3",
          cipherSuite: "TLS_AES_256_GCM_SHA384",
          negotiatedGroup: "X25519",
          pqReady: false,
          latencyMs: 42,
          summary: "Classical X25519 key exchange only.",
          error: null
        }
      ],
      scorecard,
      quote: evaluateSarahDealRules({ offerId: "pqc-hybrid-multi-service" })
    })
    expect(brief).toContain("Example Health")
    expect(brief).toContain("HIGH_HNDL")
    expect(brief).toContain("Trap #1")
  })

  it("enforces deterministic USD deal rules, $10,000 ceiling, and zero non-USD payment strings", () => {
    expect(SARAH_SELF_CLOSE_CEILING_USD).toBe(10_000)
    expect(SARAH_EMPLOYEE_CARD.selfCloseCeilingUsd).toBe(10_000)

    for (const offer of SARAH_SERVICE_CATALOG) {
      expect(offer.priceDisplayUsd).not.toMatch(/sats|lightning|bitcoin/i)
    }

    const tier1 = evaluateSarahDealRules({ offerId: "pqc-readiness-cbom" })
    expect(tier1.status).toBe("approved")
    expect(tier1.currency).toBe("USD")
    expect(tier1.amountUsd).toBe(2_500)

    const tier2WithAuditCredit = evaluateSarahDealRules({
      offerId: "pqc-hybrid-multi-service",
      applyAuditCredit14d: true
    })
    expect(tier2WithAuditCredit.status).toBe("approved")
    expect(tier2WithAuditCredit.amountUsd).toBe(7_500)
    expect(tier2WithAuditCredit.ruleRefs).toContain("rule.audit_credit_14d.v2")

    const tier3 = evaluateSarahDealRules({ offerId: "pqc-full-migration" })
    expect(tier3.status).toBe("escalate")
    expect(tier3.amountUsd).toBeNull()

    const overCeilingBundle = evaluateSarahDealRules({
      offerId: "pqc-hybrid-multi-service",
      bundleOfferIds: ["oa-fleet-sprint-starter"]
    })
    expect(overCeilingBundle.status).toBe("escalate")
    expect(overCeilingBundle.amountUsd).toBe(17_500)
  })

  it("retrieves calibrated NIST FIPS 203/204/205, CISA anti-FUD, and Bitcoin Taproot facts", () => {
    expect(PQC_ALGORITHM_SIZES.some((r) => r.algorithm === "X25519MLKEM768")).toBe(true)
    expect(PQC_BREAKAGE_TRAPS).toHaveLength(6)

    const cisaHits = lookupPqcKnowledge("cloudflare matthew prince cisa fud")
    expect(cisaHits[0]?.id).toBe("dec2-2026-advisory-calibration")

    const btcHits = lookupPqcKnowledge("bitcoin taproot bc1p utxo")
    expect(btcHits[0]?.id).toBe("bitcoin-nostr-protocol-nuance")
  })
})
