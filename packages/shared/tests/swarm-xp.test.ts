import { describe, expect, it } from "vitest"
import {
  BEP52_BLOCK_BYTES,
  buildBep52BlockProof,
  buildSwarmCheckLabelEvent,
  buildSwarmQuestCoordinate,
  buildSwarmRevocationEvent,
  buildSwarmSeedAwardEvent,
  buildSwarmSeedQuestEvent,
  classifySwarmModelTier,
  computeBep52PiecesRootFromBytes,
  computeSwarmQuestXp,
  computeTrainerLevel,
  computeWeeklySwarmRewardMicros,
  deriveSwarmSeedUniquenessKey,
  deriveSwarmXpLedger,
  formatUtcIsoWeekEpoch,
  generateNostrKeypair,
  isKeyedTrackerUrl,
  SWARM_XP_KINDS,
  trainerCurveThresholdXp,
  validateTrackerTransportUrl,
  verifyBep52BlockProof,
  type SwarmSeedQuestBody
} from "../src/swarm-xp.ts"

describe("Swarm XP & Pro Credits Primitives (#14534, #14535)", () => {
  it("enforces HTTPS on keyed tracker URLs while permitting public :6969 and loopback", () => {
    expect(isKeyedTrackerUrl("udp://tracker.pirateface.co:6969/announce")).toBe(false)
    expect(isKeyedTrackerUrl("http://tracker.pirateface.co:6969/announce")).toBe(false)
    expect(isKeyedTrackerUrl("http://tracker.pirateface.co:6970/pfct_secret/announce")).toBe(true)
    expect(isKeyedTrackerUrl("https://tracker.pirateface.co:6970/pfct_secret/announce")).toBe(true)

    expect(validateTrackerTransportUrl("udp://tracker.pirateface.co:6969/announce")).toEqual({ ok: true })
    expect(validateTrackerTransportUrl("http://tracker.pirateface.co:6969/announce")).toEqual({ ok: true })
    expect(validateTrackerTransportUrl("https://tracker.pirateface.co:6970/pfct_secret/announce")).toEqual({ ok: true })
    expect(validateTrackerTransportUrl("http://127.0.0.1:6970/pfct_test/announce")).toEqual({ ok: true })

    expect(validateTrackerTransportUrl("http://tracker.pirateface.co:6970/pfct_secret/announce")).toEqual({
      ok: false,
      reason: "keyed_tracker_requires_https"
    })
    expect(validateTrackerTransportUrl("http://tracker.example.org/announce?passkey=abc")).toEqual({
      ok: false,
      reason: "keyed_tracker_requires_https"
    })
    expect(validateTrackerTransportUrl("udp://tracker.pirateface.co:6970/pfct_secret/announce")).toEqual({
      ok: false,
      reason: "keyed_tracker_over_udp_forbidden"
    })
  })

  it("builds and verifies BEP 52 16 KiB SHA-256 Merkle proofs and rejects 1-bit tampering", () => {
    // Non-power-of-two file: 5 blocks (4 full 16 KiB + 1 short 1,234 B tail = 66,770 bytes)
    const fileBytes = new Uint8Array(4 * BEP52_BLOCK_BYTES + 1_234)
    for (let i = 0; i < fileBytes.length; i++) {
      fileBytes[i] = (i * 31 + 17) & 0xff
    }
    const tree = computeBep52PiecesRootFromBytes(fileBytes)
    expect(tree.totalBlocks).toBe(5)
    expect(tree.piecesRoot).toMatch(/^[0-9a-f]{64}$/)

    for (let idx = 0; idx < tree.totalBlocks; idx++) {
      const start = idx * BEP52_BLOCK_BYTES
      const end = Math.min(fileBytes.length, start + BEP52_BLOCK_BYTES)
      const block = fileBytes.subarray(start, end)
      const proof = buildBep52BlockProof({
        layers: tree.layers,
        blockIndex: idx,
        blockBytes: block
      })
      expect(proof.siblings.length).toBe(3) // ceil(log2(5)) = 3
      expect(
        verifyBep52BlockProof({
          piecesRoot: tree.piecesRoot,
          totalBlocks: tree.totalBlocks,
          blockIndex: idx,
          blockBytes: block,
          siblings: proof.siblings
        })
      ).toBe(true)

      // Flip 1 bit -> MUST fail verification immediately
      const tampered = new Uint8Array(block)
      tampered[0] = tampered[0]! ^ 0x01
      expect(
        verifyBep52BlockProof({
          piecesRoot: tree.piecesRoot,
          totalBlocks: tree.totalBlocks,
          blockIndex: idx,
          blockBytes: tampered,
          siblings: proof.siblings
        })
      ).toBe(false)
    }
  })

  it("computes trainer-curve-v1 levels, scarcity tiers, and weekly USD-micro rewards", () => {
    expect(trainerCurveThresholdXp(0)).toBe(0)
    expect(trainerCurveThresholdXp(1)).toBe(100)
    expect(trainerCurveThresholdXp(2)).toBe(282)
    expect(trainerCurveThresholdXp(5)).toBe(1118)

    expect(computeTrainerLevel(0).level).toBe(0)
    expect(computeTrainerLevel(99).level).toBe(0)
    expect(computeTrainerLevel(100).level).toBe(1)
    expect(computeTrainerLevel(300).level).toBe(2)
    expect(computeTrainerLevel(1118).level).toBe(5)

    expect(classifySwarmModelTier(36_000_000_000)).toBe("S")
    expect(classifySwarmModelTier(17_600_000_000)).toBe("A")
    expect(classifySwarmModelTier(2_500_000_000)).toBe("B")

    expect(computeSwarmQuestXp(36_000_000_000, 12)).toBe(120)
    expect(computeSwarmQuestXp(36_000_000_000, 3)).toBe(180) // scarce bonus

    expect(computeWeeklySwarmRewardMicros(39)).toBe(0)
    expect(computeWeeklySwarmRewardMicros(40)).toBe(1_000_000)
    expect(computeWeeklySwarmRewardMicros(120)).toBe(3_000_000)
    expect(computeWeeklySwarmRewardMicros(300)).toBe(6_250_000)
    expect(formatUtcIsoWeekEpoch(Date.UTC(2026, 11, 8))).toBe("2026-W50")
  })

  it("verifies signed NIP-XP swarm-seed awards and rejects abuse (self-check, slow proxy, conflicts, revocation)", () => {
    const referee = generateNostrKeypair()
    const checker = generateNostrKeypair()
    const seeder = generateNostrKeypair()
    const btmh = "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c"
    const piecesRoot = "4689736b18cb45291bb85217a07074e5de390fe24843d8990f63da865063505f"
    const opensAt = 1_796_601_600 // 2026-12-07T00:00:00Z
    const closesAt = opensAt + 7 * 86_400

    const questBody: SwarmSeedQuestBody = {
      v: 1,
      requires: [],
      type: "quest",
      id: "swarm.qwen4-q4km.2026-w50",
      version: 1,
      season: { id: "swarm-2026-q4", opens_at: opensAt, closes_at: closesAt },
      title: "Seed Qwen4 Q4_K_M",
      objective: "Pass 2 verified 16 KiB BEP 52 Merkle checks across 2 UTC days.",
      completions: "per-awardee",
      max_awards: 100,
      acceptance: {
        rule: "swarm-seed",
        btmh,
        pieces_root: piecesRoot,
        epoch: "2026-W50",
        checkers: [checker.pubkeyHex],
        min_passes: 2,
        min_distinct_days: 2,
        max_fail_ratio_bps: 1500,
        min_delivery_receipts: 0
      },
      reference: null,
      award: { seeder: 120 }
    }
    const questEv = buildSwarmSeedQuestEvent(referee.privateKeyHex, questBody, opensAt)
    const coord = buildSwarmQuestCoordinate(referee.pubkeyHex, questBody.id, questBody.version)

    const passDay1 = buildSwarmCheckLabelEvent(
      checker.privateKeyHex,
      {
        v: 1,
        type: "swarm-check",
        btmh,
        pieces_root: piecesRoot,
        seeder: seeder.pubkeyHex,
        epoch: "2026-W50",
        checked_at: opensAt + 3600,
        challenge_nonce: "0123456789abcdef0123456789abcdef",
        blocks_verified: 8,
        burst_ms: 48,
        observed_seeders: 4,
        verdict: "seed-pass"
      },
      opensAt + 3600
    )

    const passDay2 = buildSwarmCheckLabelEvent(
      checker.privateKeyHex,
      {
        v: 1,
        type: "swarm-check",
        btmh,
        pieces_root: piecesRoot,
        seeder: seeder.pubkeyHex,
        epoch: "2026-W50",
        checked_at: opensAt + 86_400 + 3600,
        challenge_nonce: "fedcba9876543210fedcba9876543210",
        blocks_verified: 8,
        burst_ms: 61,
        observed_seeders: 4,
        verdict: "seed-pass"
      },
      opensAt + 86_400 + 3600
    )

    const slowProxyCheck = buildSwarmCheckLabelEvent(
      checker.privateKeyHex,
      {
        v: 1,
        type: "swarm-check",
        btmh,
        pieces_root: piecesRoot,
        seeder: seeder.pubkeyHex,
        epoch: "2026-W50",
        checked_at: opensAt + 2 * 86_400,
        challenge_nonce: "aaaa1111bbbb2222cccc3333dddd4444",
        blocks_verified: 8,
        burst_ms: 1450, // exceeds 750ms anti-proxy burst limit!
        observed_seeders: 4,
        verdict: "seed-pass"
      },
      opensAt + 2 * 86_400
    )

    const ukey = deriveSwarmSeedUniquenessKey("2026-W50", btmh, seeder.pubkeyHex)
    const awardEv = buildSwarmSeedAwardEvent(
      referee.privateKeyHex,
      {
        v: 1,
        requires: [],
        type: "award",
        quest: { id: questEv.id, pubkey: referee.pubkeyHex, kind: SWARM_XP_KINDS.quest, coordinate: coord },
        key: ukey,
        accepted_at: opensAt + 86_400 + 4000,
        evidence: [
          { id: passDay1.id, pubkey: checker.pubkeyHex, kind: SWARM_XP_KINDS.checkLabel },
          { id: passDay2.id, pubkey: checker.pubkeyHex, kind: SWARM_XP_KINDS.checkLabel }
        ],
        awardees: [{ role: "seeder", pubkey: seeder.pubkeyHex, xp: 120 }]
      },
      opensAt + 86_400 + 4000
    )

    // 1. Valid derivation counts 120 XP.
    const okLedger = deriveSwarmXpLedger({
      trustedReferees: [referee.pubkeyHex],
      questEvents: [questEv],
      checkEvents: [passDay1, passDay2],
      awardEvents: [awardEv],
      revocationEvents: []
    })
    expect(okLedger.xpByPubkey[seeder.pubkeyHex]).toBe(120)
    expect(okLedger.countedAwards).toHaveLength(1)
    expect(okLedger.conflicts).toHaveLength(0)

    // 2. Award citing slow HF-proxy check (>750ms) is refused.
    const badProxyAward = buildSwarmSeedAwardEvent(
      referee.privateKeyHex,
      {
        v: 1,
        requires: [],
        type: "award",
        quest: { id: questEv.id, pubkey: referee.pubkeyHex, kind: SWARM_XP_KINDS.quest, coordinate: coord },
        key: ukey,
        accepted_at: opensAt + 2 * 86_400 + 100,
        evidence: [
          { id: passDay1.id, pubkey: checker.pubkeyHex, kind: SWARM_XP_KINDS.checkLabel },
          { id: slowProxyCheck.id, pubkey: checker.pubkeyHex, kind: SWARM_XP_KINDS.checkLabel }
        ],
        awardees: [{ role: "seeder", pubkey: seeder.pubkeyHex, xp: 120 }]
      },
      opensAt + 2 * 86_400 + 100
    )
    const proxyLedger = deriveSwarmXpLedger({
      trustedReferees: [referee.pubkeyHex],
      questEvents: [questEv],
      checkEvents: [passDay1, slowProxyCheck],
      awardEvents: [badProxyAward],
      revocationEvents: []
    })
    expect(proxyLedger.xpByPubkey[seeder.pubkeyHex]).toBeUndefined()
    expect(proxyLedger.refusals[0]?.reason).toContain("insufficient_passes")

    // 3. Referee equivocation (two live awards on same key) counts for no one.
    const dupAward = buildSwarmSeedAwardEvent(
      referee.privateKeyHex,
      {
        v: 1,
        requires: [],
        type: "award",
        quest: { id: questEv.id, pubkey: referee.pubkeyHex, kind: SWARM_XP_KINDS.quest, coordinate: coord },
        key: ukey,
        accepted_at: opensAt + 86_400 + 5000,
        evidence: [
          { id: passDay1.id, pubkey: checker.pubkeyHex, kind: SWARM_XP_KINDS.checkLabel },
          { id: passDay2.id, pubkey: checker.pubkeyHex, kind: SWARM_XP_KINDS.checkLabel }
        ],
        awardees: [{ role: "seeder", pubkey: seeder.pubkeyHex, xp: 120 }]
      },
      opensAt + 86_400 + 5000
    )
    const conflictLedger = deriveSwarmXpLedger({
      trustedReferees: [referee.pubkeyHex],
      questEvents: [questEv],
      checkEvents: [passDay1, passDay2],
      awardEvents: [awardEv, dupAward],
      revocationEvents: []
    })
    expect(conflictLedger.countedAwards).toHaveLength(0)
    expect(conflictLedger.conflicts.some((c) => c.startsWith("duplicate_key:"))).toBe(true)

    // 4. Irreversible `3194` revocation removes the award cleanly.
    const revEv = buildSwarmRevocationEvent(
      referee.privateKeyHex,
      {
        v: 1,
        requires: [],
        type: "revocation",
        award: { id: awardEv.id, pubkey: referee.pubkeyHex, kind: SWARM_XP_KINDS.award },
        reason: "sybil_farm_detected"
      },
      opensAt + 86_400 + 6000
    )
    const revokedLedger = deriveSwarmXpLedger({
      trustedReferees: [referee.pubkeyHex],
      questEvents: [questEv],
      checkEvents: [passDay1, passDay2],
      awardEvents: [awardEv],
      revocationEvents: [revEv]
    })
    expect(revokedLedger.countedAwards).toHaveLength(0)
    expect(revokedLedger.revokedAwardIds).toContain(awardEv.id)

    // 5. Forged / tampered BIP-340 Schnorr signature on an award is strictly refused.
    const forgedAward = {
      ...awardEv,
      sig: `${awardEv.sig.slice(0, -1)}${awardEv.sig.endsWith("0") ? "1" : "0"}`
    }
    const forgedLedger = deriveSwarmXpLedger({
      trustedReferees: [referee.pubkeyHex],
      questEvents: [questEv],
      checkEvents: [passDay1, passDay2],
      awardEvents: [forgedAward],
      revocationEvents: []
    })
    expect(forgedLedger.countedAwards).toHaveLength(0)
    expect(forgedLedger.refusals.some((r) => r.reason === "award:invalid_signature")).toBe(true)
  })
})
