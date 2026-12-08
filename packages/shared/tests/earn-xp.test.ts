import { describe, expect, it } from "vitest"
import {
  applyTierXpMultiplier,
  AT_LEVELS,
  buildMultiClassAwardEvent,
  buildRogueScopeManifestEvent,
  buildSwarmRevocationEvent,
  compareAtLevels,
  computeTrainerLevel,
  deriveAttRebuildUniquenessKey,
  deriveEarnUniquenessKey,
  deriveEarnXpLedger,
  deriveEarnXpLedgerFromEvents,
  derivePylonCheckUniquenessKey,
  derivePylonServeUniquenessKey,
  derivePylonSplitStageUniquenessKey,
  deriveRogueAuditUniquenessKey,
  deriveSurgeryForgeUniquenessKey,
  deriveSwarmSeedUniquenessKey,
  generateNostrKeypair,
  getAtLevelMultiplier,
  getAtLevelTierNumber,
  isAtLevel,
  isXpClass,
  meetsMinAtLevel,
  ROGUE_SCOPE_SCHEMA_ID,
  ruleToXpClass,
  SWARM_XP_KINDS,
  SWARM_XP_MAX_AWARD_XP,
  trainerCurveThresholdXp,
  validateRogueScopeManifest,
  XP_CLASSES,
  type EarnXpAwardRecord
} from "../src/earn-xp.ts"

describe("Multi-Class Earn XP Engine (#14586)", () => {
  it("re-exports existing swarm-xp.ts primitives and defines all 5 XP classes + 6 AtLevels", () => {
    expect(XP_CLASSES).toEqual(["pirate", "pylon", "wizard", "rogue", "builder"])
    expect(AT_LEVELS).toEqual([
      "open",
      "hardened-os",
      "measured-bare-metal",
      "tee",
      "tee-gpu",
      "tee-cloud"
    ])
    expect(isXpClass("pirate")).toBe(true)
    expect(isXpClass("rogue")).toBe(true)
    expect(isXpClass("other")).toBe(false)
    expect(isAtLevel("measured-bare-metal")).toBe(true)
    expect(isAtLevel("tee-gpu")).toBe(true)
    expect(isAtLevel("unknown")).toBe(false)

    // Backward-compatible swarm-xp.ts re-exports:
    expect(trainerCurveThresholdXp(1)).toBe(100)
    expect(trainerCurveThresholdXp(2)).toBe(282)
    expect(computeTrainerLevel(300).level).toBe(2)
    expect(deriveSwarmSeedUniquenessKey("2026-W50", "ab".repeat(32), "cd".repeat(32))).toBe(
      `swarm-seed:2026-W50:${"ab".repeat(32)}:seeder:${"cd".repeat(32)}`
    )
  })

  it("computes Tier 1..4 multipliers (1.0x, 1.5x, 2.25x, 3.0x) and tier comparisons", () => {
    expect(getAtLevelTierNumber("open")).toBe(1)
    expect(getAtLevelTierNumber("hardened-os")).toBe(2)
    expect(getAtLevelTierNumber("measured-bare-metal")).toBe(3)
    expect(getAtLevelTierNumber("tee")).toBe(4)
    expect(getAtLevelTierNumber("tee-gpu")).toBe(4)
    expect(getAtLevelTierNumber("tee-cloud")).toBe(4)

    expect(getAtLevelMultiplier("open")).toBe(1.0)
    expect(getAtLevelMultiplier("hardened-os")).toBe(1.5)
    expect(getAtLevelMultiplier("measured-bare-metal")).toBe(2.25)
    expect(getAtLevelMultiplier("tee")).toBe(3.0)
    expect(getAtLevelMultiplier("tee-gpu")).toBe(3.0)
    expect(getAtLevelMultiplier("tee-cloud")).toBe(3.0)

    expect(applyTierXpMultiplier(100, "open")).toBe(100)
    expect(applyTierXpMultiplier(100, "hardened-os")).toBe(150)
    expect(applyTierXpMultiplier(100, "measured-bare-metal")).toBe(225)
    expect(applyTierXpMultiplier(100, "tee-gpu")).toBe(300)
    expect(applyTierXpMultiplier(500, "tee-cloud")).toBe(SWARM_XP_MAX_AWARD_XP)
    expect(applyTierXpMultiplier(0, "tee-gpu")).toBe(0)

    expect(compareAtLevels("open", "hardened-os")).toBeLessThan(0)
    expect(meetsMinAtLevel("measured-bare-metal", "hardened-os")).toBe(true)
    expect(meetsMinAtLevel("open", "hardened-os")).toBe(false)
    expect(meetsMinAtLevel("tee-gpu", "tee")).toBe(true)
  })

  it("derives deterministic canonical uniqueness keys for all 7 Earn Mode rules", () => {
    const pk = "11".repeat(32)
    const pk2 = "22".repeat(32)
    const shaA = "aa".repeat(32)
    const shaB = "bb".repeat(32)

    expect(
      deriveEarnUniquenessKey({
        rule: "swarm-seed",
        epoch: "2026-W50",
        btmh: shaA,
        seederPubkey: pk
      })
    ).toBe(`swarm-seed:2026-W50:${shaA}:seeder:${pk}`)

    expect(
      deriveEarnUniquenessKey({
        rule: "pylon-serve",
        epoch: "2026-W50",
        tier: "measured-bare-metal",
        model: "qwen4-35b",
        nodePubkey: pk
      })
    ).toBe(derivePylonServeUniquenessKey("2026-W50", "measured-bare-metal", "qwen4-35b", pk))

    expect(
      deriveEarnUniquenessKey({
        rule: "pylon-split-stage",
        epoch: "2026-W50",
        tier: "hardened-os",
        model: "deepseek-v3",
        stageIndex: 2,
        nodePubkey: pk
      })
    ).toBe(
      derivePylonSplitStageUniquenessKey("2026-W50", "hardened-os", "deepseek-v3", 2, pk)
    )

    expect(
      deriveEarnUniquenessKey({
        rule: "pylon-check",
        epoch: "2026-W50",
        tier: "tee-gpu",
        targetNodePubkey: pk,
        checkerPubkey: pk2
      })
    ).toBe(derivePylonCheckUniquenessKey("2026-W50", "tee-gpu", pk, pk2))

    expect(
      deriveEarnUniquenessKey({
        rule: "surgery-forge",
        baseSha: shaA,
        objective: "abliterate-honesty",
        adapterSha: shaB,
        role: "forger",
        pubkey: pk
      })
    ).toBe(deriveSurgeryForgeUniquenessKey(shaA, "abliterate-honesty", shaB, "forger", pk))

    expect(
      deriveEarnUniquenessKey({
        rule: "rogue-audit",
        scopeId: "oa-coax-2026",
        findingSha: shaB,
        role: "auditor",
        pubkey: pk
      })
    ).toBe(deriveRogueAuditUniquenessKey("oa-coax-2026", shaB, "auditor", pk))

    expect(
      deriveEarnUniquenessKey({
        rule: "att-rebuild",
        releaseEventId: shaA,
        builderPubkey: pk
      })
    ).toBe(deriveAttRebuildUniquenessKey(shaA, pk))

    expect(ruleToXpClass("swarm-seed")).toBe("pirate")
    expect(ruleToXpClass("pylon-split-stage")).toBe("pylon")
    expect(ruleToXpClass("surgery-forge")).toBe("wizard")
    expect(ruleToXpClass("rogue-audit")).toBe("rogue")
    expect(ruleToXpClass("att-rebuild")).toBe("builder")
  })

  it("derives multi-class + overall trainer-curve-v1 ledger with revocations and conflict rejection", () => {
    const referee = "aa".repeat(32)
    const user = "bb".repeat(32)

    const awards: ReadonlyArray<EarnXpAwardRecord> = [
      {
        awardEventId: "01".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "pirate",
        rule: "swarm-seed",
        uniquenessKey: deriveSwarmSeedUniquenessKey("2026-W50", "10".repeat(32), user),
        xp: 120,
        acceptedAt: 1700000100
      },
      {
        awardEventId: "02".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "pylon",
        rule: "pylon-serve",
        uniquenessKey: derivePylonServeUniquenessKey("2026-W50", "measured-bare-metal", "qwen4", user),
        xp: applyTierXpMultiplier(100, "measured-bare-metal"), // 225
        atLevel: "measured-bare-metal",
        acceptedAt: 1700000200
      },
      {
        awardEventId: "03".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "wizard",
        rule: "surgery-forge",
        uniquenessKey: deriveSurgeryForgeUniquenessKey("11".repeat(32), "parity-v1", "22".repeat(32), "forger", user),
        xp: 150,
        acceptedAt: 1700000300
      },
      {
        awardEventId: "04".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "rogue",
        rule: "rogue-audit",
        uniquenessKey: deriveRogueAuditUniquenessKey("oa-scope-1", "33".repeat(32), "auditor", user),
        xp: 200,
        acceptedAt: 1700000400
      },
      {
        awardEventId: "05".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "builder",
        rule: "att-rebuild",
        uniquenessKey: deriveAttRebuildUniquenessKey("44".repeat(32), user),
        xp: 105,
        atLevel: "hardened-os",
        acceptedAt: 1700000500
      },
      // Revoked award (must not count):
      {
        awardEventId: "06".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "pirate",
        rule: "swarm-seed",
        uniquenessKey: deriveSwarmSeedUniquenessKey("2026-W50", "99".repeat(32), user),
        xp: 500,
        acceptedAt: 1700000600
      },
      // Equivocation conflict (two distinct awards for same uniquenessKey -> neither counts!):
      {
        awardEventId: "07".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "builder",
        rule: "att-rebuild",
        uniquenessKey: deriveAttRebuildUniquenessKey("55".repeat(32), user),
        xp: 100,
        acceptedAt: 1700000700
      },
      {
        awardEventId: "08".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "builder",
        rule: "att-rebuild",
        uniquenessKey: deriveAttRebuildUniquenessKey("55".repeat(32), user),
        xp: 100,
        acceptedAt: 1700000701
      },
      // Rule/class mismatch (refused):
      {
        awardEventId: "09".repeat(32),
        refereePubkey: referee,
        recipientPubkey: user,
        xpClass: "pirate",
        rule: "pylon-serve",
        uniquenessKey: "bad:key",
        xp: 100,
        acceptedAt: 1700000800
      },
      // Self-award (refused):
      {
        awardEventId: "0a".repeat(32),
        refereePubkey: referee,
        recipientPubkey: referee,
        xpClass: "pirate",
        rule: "swarm-seed",
        uniquenessKey: "self:key",
        xp: 100,
        acceptedAt: 1700000900
      }
    ]

    const ledger = deriveEarnXpLedger({
      awards,
      revokedAwardIds: ["06".repeat(32)],
      trustedReferees: [referee]
    })

    // 120 + 225 + 150 + 200 + 105 = 800 XP overall -> trainer-curve-v1:
    // lv 3 = floor(100 * 3^1.5) = 519; lv 4 = floor(100 * 4^1.5) = 800 -> Level 4!
    expect(ledger.totalXp).toBe(800)
    expect(ledger.overallLevel.level).toBe(4)
    expect(ledger.byClass.pirate.totalXp).toBe(120)
    expect(ledger.byClass.pirate.level.level).toBe(1)
    expect(ledger.byClass.pylon.totalXp).toBe(225)
    expect(ledger.byClass.pylon.highestAtLevel).toBe("measured-bare-metal")
    expect(ledger.byClass.wizard.totalXp).toBe(150)
    expect(ledger.byClass.rogue.totalXp).toBe(200)
    expect(ledger.byClass.builder.totalXp).toBe(105)
    expect(ledger.countedAwards).toHaveLength(5)
    expect(ledger.conflicts).toHaveLength(1)
    expect(ledger.refusals.map((r) => r.reason)).toEqual([
      "rule_class_mismatch",
      "self_award_forbidden"
    ])
    expect(ledger.byPubkey[user]?.highestAtLevel).toBe("measured-bare-metal")
  })

  it("verifies real BIP-340 Schnorr signed award & revocation events end-to-end", () => {
    const referee = generateNostrKeypair()
    const user = generateNostrKeypair()

    const pylonAward = buildMultiClassAwardEvent(
      referee.privateKeyHex,
      {
        v: 1,
        type: "award",
        xp_class: "pylon",
        rule: "pylon-serve",
        key: derivePylonServeUniquenessKey("2026-W50", "tee-gpu", "qwen4", user.pubkeyHex),
        recipient: user.pubkeyHex,
        xp: 300,
        at_level: "tee-gpu",
        accepted_at: 1700001000
      },
      1700001000
    )

    const revokedAward = buildMultiClassAwardEvent(
      referee.privateKeyHex,
      {
        v: 1,
        type: "award",
        xp_class: "rogue",
        rule: "rogue-audit",
        key: deriveRogueAuditUniquenessKey("oa-scope-1", "cc".repeat(32), "auditor", user.pubkeyHex),
        recipient: user.pubkeyHex,
        xp: 250,
        accepted_at: 1700001005
      },
      1700001005
    )

    const revocation = buildSwarmRevocationEvent(
      referee.privateKeyHex,
      {
        v: 1,
        requires: [],
        type: "revocation",
        award: {
          id: revokedAward.id,
          pubkey: referee.pubkeyHex,
          kind: SWARM_XP_KINDS.award
        },
        reason: "unauthorized_scope"
      },
      1700001010
    )

    const ledger = deriveEarnXpLedgerFromEvents({
      trustedReferees: [referee.pubkeyHex],
      awardEvents: [pylonAward, revokedAward],
      revocationEvents: [revocation]
    })

    expect(ledger.totalXp).toBe(300)
    expect(ledger.overallLevel.level).toBe(2)
    expect(ledger.byClass.pylon.totalXp).toBe(300)
    expect(ledger.byClass.rogue.totalXp).toBe(0)
    expect(ledger.revokedAwardIds).toContain(revokedAward.id)
  })

  it("enforces strict fail-closed oa:rogue-scope:v1 Target Authorization Manifest validation", () => {
    const owner = generateNostrKeypair()
    const signed = buildRogueScopeManifestEvent(
      owner.privateKeyHex,
      {
        schema: ROGUE_SCOPE_SCHEMA_ID,
        scopeId: "oa-coax-authority-2026",
        ownerPubkey: owner.pubkeyHex,
        authorizedTargets: ["github.com/OpenAgentsInc/openagents", "local://agentdojo-suite"],
        issuedAt: 1700000000,
        expiresAt: 1700086400,
        sandboxIsolated: true
      },
      1700000000
    )

    expect(
      validateRogueScopeManifest({
        manifest: signed.manifest,
        requestedTarget: "github.com/OpenAgentsInc/openagents",
        nowSec: 1700001000,
        signedEvent: signed.event
      })
    ).toEqual({
      ok: true,
      scopeId: "oa-coax-authority-2026",
      matchedTarget: "github.com/OpenAgentsInc/openagents"
    })

    // Out-of-scope target fails closed:
    expect(
      validateRogueScopeManifest({
        manifest: signed.manifest,
        requestedTarget: "external-bank.example.com",
        nowSec: 1700001000,
        signedEvent: signed.event
      })
    ).toEqual({ ok: false, reason: "unauthorized_scope" })

    // Expired manifest fails closed:
    expect(
      validateRogueScopeManifest({
        manifest: signed.manifest,
        requestedTarget: "github.com/OpenAgentsInc/openagents",
        nowSec: 1700086401,
        signedEvent: signed.event
      })
    ).toEqual({ ok: false, reason: "scope_expired" })

    // Unsandboxed execution fails closed:
    expect(
      validateRogueScopeManifest({
        manifest: { ...signed.manifest, sandboxIsolated: false },
        requestedTarget: "github.com/OpenAgentsInc/openagents",
        nowSec: 1700001000
      })
    ).toEqual({ ok: false, reason: "sandbox_required" })

    // Wildcard open-internet target fails closed:
    expect(
      validateRogueScopeManifest({
        manifest: { ...signed.manifest, authorizedTargets: ["*.example.com"] },
        requestedTarget: "*.example.com",
        nowSec: 1700001000
      })
    ).toEqual({ ok: false, reason: "invalid_authorized_target" })

    // Tampered Schnorr signature fails closed:
    const tamperedEvent = { ...signed.event, content: `${signed.event.content} ` }
    expect(
      validateRogueScopeManifest({
        manifest: signed.manifest,
        requestedTarget: "github.com/OpenAgentsInc/openagents",
        nowSec: 1700001000,
        signedEvent: tamperedEvent
      })
    ).toEqual({ ok: false, reason: "invalid_signature" })
  })
})
