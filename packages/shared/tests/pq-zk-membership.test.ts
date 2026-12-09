import { describe, expect, it } from "vitest"
import {
  PQ_ZK_ADMIT_ALLOW,
  PQ_ZK_CRYPTO_FAMILY_MASK,
  PQ_ZK_DENY_DOUBLE_SIGNAL,
  PQ_ZK_DENY_DUPLICATE_SIGNAL,
  PQ_ZK_DENY_EPOCH_MISMATCH,
  PQ_ZK_DENY_INVALID_PARAMS,
  PQ_ZK_DENY_INVALID_PROOF,
  PQ_ZK_DENY_SLOT_OUT_OF_RANGE,
  PQ_ZK_DENY_TABLE_FULL,
  PQ_ZK_GL_EPS,
  PQ_ZK_GL_INV2,
  PQ_ZK_GL_P,
  PQ_ZK_GL_ROOT32,
  PQ_ZK_PROOF_BYTES,
  admitPqZkSignal,
  bytes32ToLimbs4,
  bytes32ToLimbs4Strict,
  createPqZkNullifierTable,
  glAdd,
  glInv,
  glMul,
  glPow,
  glReduce,
  glRootOfUnity,
  glSub,
  limbs4ToBytes32,
  pqZkCommitSecret,
  pqZkDeriveNullifier,
  pqZkDeriveSlope,
  pqZkEvalShare,
  pqZkMerkleParent,
  pqZkMerkleRoot,
  pqZkNtt,
  pqZkRecoverSecretOnDoubleSignal,
  pqZkSignalX,
  pqZkStarkCommitSecret,
  pqZkStarkDeriveNullifier,
  pqZkStarkEvalShare,
  pqZkStarkMerkleRoot,
  pqZkStarkRecoverSecretOnDoubleSignal,
  provePqZkMembership,
  verifyPqZkMembership
} from "../src/pq-zk-membership.ts"
import { blake3Hash } from "../src/e2ee-v3-primitives.ts"
import { concatBytes, utf8Encode } from "../src/sha256.ts"

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

describe("PQ-RLN Hash-Only Post-Quantum ZK Membership & Sybil Resistance (RFC-003 §9)", () => {
  it("uses exclusively HASH_SYMMETRIC (0x10) and exact Goldilocks prime field arithmetic", () => {
    expect(PQ_ZK_CRYPTO_FAMILY_MASK).toBe(0x10)
    expect(PQ_ZK_GL_P).toBe(0xffff_ffff_0000_0001n)
    expect(glReduce(0n)).toBe(0n)
    expect(glReduce(PQ_ZK_GL_P)).toBe(0n)
    expect(glReduce(0xffff_ffff_ffff_ffffn)).toBe(PQ_ZK_GL_EPS - 1n)
    expect(glAdd(PQ_ZK_GL_P - 1n, 1n)).toBe(0n)
    expect(glSub(0n, 1n)).toBe(PQ_ZK_GL_P - 1n)
    expect(glMul(PQ_ZK_GL_P - 1n, PQ_ZK_GL_P - 1n)).toBe(1n)
    expect(glMul(2n, PQ_ZK_GL_INV2)).toBe(1n)
    expect(glInv(0n)).toBe(0n)

    const a = 0x1234_5678_9abc_def0n
    const b = 0xfedc_ba98_7654_3210n
    expect(glMul(a, glInv(a))).toBe(1n)
    expect(glMul(b, glInv(b))).toBe(1n)
    expect(glMul(a, b)).toBe(glMul(b, a))

    expect(glRootOfUnity(0)).toBe(1n)
    expect(glRootOfUnity(1)).toBe(PQ_ZK_GL_P - 1n)
    expect(glRootOfUnity(32)).toBe(PQ_ZK_GL_ROOT32)
    expect(glPow(PQ_ZK_GL_ROOT32, 1n << 31n)).toBe(PQ_ZK_GL_P - 1n)
    expect(glPow(PQ_ZK_GL_ROOT32, 1n << 32n)).toBe(1n)

    const orig = Array.from({ length: 32 }, (_, i) => BigInt(i * 1_000_003 + 17))
    const buf = [...orig]
    pqZkNtt(buf, 5, false)
    pqZkNtt(buf, 5, true)
    expect(buf).toEqual(orig)
  })

  it("matches exact RFC-003 §9.1 BLAKE3 formulas, depth-20 Merkle root, and lossless 32-byte double-signal recovery", () => {
    const sk = Uint8Array.from({ length: 32 }, (_, i) => (0x10 + i * 7) & 0xff)
    const roomId = Uint8Array.from({ length: 32 }, (_, i) => (0xa0 + i * 3) & 0xff)
    const p1 = Uint8Array.from({ length: 32 }, (_, i) => (0x20 + i) & 0xff)
    const p2 = Uint8Array.from({ length: 32 }, (_, i) => (0x60 + i * 5) & 0xff)

    const skc = pqZkCommitSecret(sk)
    const refCommit = blake3Hash(concatBytes(utf8Encode("oa.zk.rln.v1.commit"), sk), 32)
    expect(toHex(skc)).toBe(toHex(refCommit))
    // Cross-language KAT parity with #authority runtime/crypto/pq_zk_membership.coax
    expect(toHex(skc)).toBe("cd5d6cd7b0496ff224509234cd9842e5a698d0de129290ae4a222fe9ce384d21")

    const sibs20 = Uint8Array.from({ length: 20 * 32 }, (_, i) => (i * 29 + 11) & 0xff)
    const root20a = pqZkMerkleRoot(skc, 524289, sibs20, 20)
    const root20b = pqZkMerkleRoot(skc, 524288, sibs20, 20)
    expect(toHex(root20a)).toBe("729a12f859b08dd5a585505f0c1a5fd1264dbf86cae03e4e337d174bdd177bbd")
    expect(toHex(root20a)).not.toBe(toHex(root20b))
    expect(toHex(pqZkMerkleParent(skc, roomId))).toBe(
      toHex(blake3Hash(concatBytes(utf8Encode("oa.zk.rln.v1.merkle"), skc, roomId), 32))
    )

    const nullifier = pqZkDeriveNullifier(skc, roomId, 42n, 7)
    expect(toHex(nullifier)).toBe("414b91bf24588caf365bb54944565a9de2bddfb6adb95aaae1ddbc0a9d5cf01a")
    const slope = pqZkDeriveSlope(sk, roomId, 42n, 7)
    expect(slope.length).toBe(32)

    const s1 = pqZkEvalShare(sk, roomId, 42n, 7, p1)
    const s2 = pqZkEvalShare(sk, roomId, 42n, 7, p2)
    expect(s1.signalX).toBe(0x2324_e18a_1801_b8edn)
    expect(s1.shareY[0]).toBe(0xbb6e_aced_83c2_1673n)
    expect(s1.signalX).not.toBe(s2.signalX)

    // Same signalX cannot recover
    expect(
      pqZkRecoverSecretOnDoubleSignal(roomId, 42n, 7, nullifier, s1.signalX, s1.shareY, s1.signalX, s1.shareY)
    ).toBeNull()

    // Two distinct signals in the same (room, epoch, slot) recover exact 32-byte sk & sk_commit
    const rec = pqZkRecoverSecretOnDoubleSignal(
      roomId,
      42n,
      7,
      nullifier,
      s1.signalX,
      s1.shareY,
      s2.signalX,
      s2.shareY
    )
    expect(rec).not.toBeNull()
    expect(toHex(rec!.sk32)).toBe(toHex(sk))
    expect(toHex(rec!.skCommit32)).toBe(toHex(skc))

    // Lossless recovery even when limb 0 >= GL_P (0xFFFFFFFF_FFFFFFFE)
    const skHi = new Uint8Array(sk)
    skHi.fill(0xff, 0, 8)
    skHi[0] = 0xfe
    const skcHi = pqZkCommitSecret(skHi)
    const nullHi = pqZkDeriveNullifier(skcHi, roomId, 99n, 3)
    const sh1 = pqZkEvalShare(skHi, roomId, 99n, 3, p1)
    const sh2 = pqZkEvalShare(skHi, roomId, 99n, 3, p2)
    const recHi = pqZkRecoverSecretOnDoubleSignal(
      roomId,
      99n,
      3,
      nullHi,
      sh1.signalX,
      sh1.shareY,
      sh2.signalX,
      sh2.shareY
    )
    expect(recHi).not.toBeNull()
    expect(toHex(recHi!.sk32)).toBe(toHex(skHi))
    expect(toHex(recHi!.skCommit32)).toBe(toHex(skcHi))

    // Limb codec strictness
    const nonCanon = new Uint8Array(32).fill(0xff)
    expect(bytes32ToLimbs4Strict(nonCanon)).toBeNull()
    expect(limbs4ToBytes32(bytes32ToLimbs4(sk))).toEqual(sk)
  })

  it("proves and verifies genuine ZK FRI-STARK proofs (depth 8 & depth 20), rejects tampering, and slashes double-signals", () => {
    const sk = Uint8Array.from({ length: 32 }, (_, i) => (0x11 + i * 5) & 0xff)
    sk[7] = 0x10
    sk[15] = 0x20
    sk[23] = 0x30
    sk[31] = 0x40
    const roomId = Uint8Array.from({ length: 32 }, (_, i) => (0x80 + i * 3) & 0xff)
    const p1 = Uint8Array.from({ length: 32 }, (_, i) => (0x31 + i) & 0xff)
    const p2 = Uint8Array.from({ length: 32 }, (_, i) => (0x71 + i * 7) & 0xff)
    const seed1 = Uint8Array.from({ length: 32 }, (_, i) => (0x55 + i) & 0xff)
    const seed2 = Uint8Array.from({ length: 32 }, (_, i) => (0x99 + i) & 0xff)

    const skc = pqZkStarkCommitSecret(sk)
    const sibs8 = new Uint8Array(8 * 32)
    for (let d = 0; d < 8; d++) {
      for (let i = 0; i < 32; i++) sibs8[d * 32 + i] = (d * 17 + i * 13 + 7) & 0x7f
    }
    const leafIdx8 = 173
    const root8 = pqZkStarkMerkleRoot(skc, leafIdx8, sibs8, 8)

    const proof1 = provePqZkMembership({
      sk32: sk,
      leafIndex: leafIdx8,
      siblings: sibs8,
      depth: 8,
      roomId32: roomId,
      epoch: 7n,
      slot: 5,
      kSlots: 64,
      payloadDigest32: p1,
      blindingSeed32: seed1
    })
    expect(proof1.proofBytes.length).toBe(PQ_ZK_PROOF_BYTES)
    expect(toHex(skc)).toBe("e904c69ce2ce7cb9cb28754807461df6b061aa4dd80a928d9783b91f9ba82f3e")
    expect(toHex(root8)).toBe("4ef653b3b619284d4228ca99f6a13d4896e7dc831a54adcc54743fcd6541d807")
    expect(toHex(proof1.nullifier32)).toBe("e91e64bfa220240644e6777ae39c5d63639c3972a5734bdb242646a0f20dc990")
    expect(toHex(blake3Hash(proof1.proofBytes, 32))).toBe(
      "d9a4d695c148440bbe0951b701bc28aec95fab51dc2ba2fc7cd2700921928117"
    )
    expect(toHex(proof1.nullifier32)).toBe(toHex(pqZkStarkDeriveNullifier(skc, roomId, 7n, 5)))
    expect(proof1.shareY).toEqual(pqZkStarkEvalShare(sk, roomId, 7n, 5, p1).shareY)

    // Verifier never sees sk, sk_commit, or leaf_index
    const verified = verifyPqZkMembership({
      merkleRoot32: root8,
      depth: 8,
      roomId32: roomId,
      epoch: 7n,
      slot: 5,
      kSlots: 64,
      payloadDigest32: p1,
      nullifier32: proof1.nullifier32,
      shareY: proof1.shareY,
      proofBytes: proof1.proofBytes
    })
    expect(verified).toBe(true)

    // Tampering with root, nullifier, payload, share, epoch, slot, kSlots, or proof bytes fails closed
    const badRoot = new Uint8Array(root8)
    badRoot[0]! ^= 1
    expect(
      verifyPqZkMembership({
        merkleRoot32: badRoot,
        depth: 8,
        roomId32: roomId,
        epoch: 7n,
        slot: 5,
        kSlots: 64,
        payloadDigest32: p1,
        nullifier32: proof1.nullifier32,
        shareY: proof1.shareY,
        proofBytes: proof1.proofBytes
      })
    ).toBe(false)

    const badProof = new Uint8Array(proof1.proofBytes)
    badProof[2000]! ^= 1
    expect(
      verifyPqZkMembership({
        merkleRoot32: root8,
        depth: 8,
        roomId32: roomId,
        epoch: 7n,
        slot: 5,
        kSlots: 64,
        payloadDigest32: p1,
        nullifier32: proof1.nullifier32,
        shareY: proof1.shareY,
        proofBytes: badProof
      })
    ).toBe(false)

    // Second distinct message in SAME (roomId, epoch=7, slot=5) -> colliding nullifier -> slashing!
    const proof2 = provePqZkMembership({
      sk32: sk,
      leafIndex: leafIdx8,
      siblings: sibs8,
      depth: 8,
      roomId32: roomId,
      epoch: 7n,
      slot: 5,
      kSlots: 64,
      payloadDigest32: p2,
      blindingSeed32: seed2
    })
    expect(toHex(proof2.nullifier32)).toBe(toHex(proof1.nullifier32))

    const directRec = pqZkStarkRecoverSecretOnDoubleSignal(
      roomId,
      7n,
      5,
      proof1.nullifier32,
      pqZkSignalX(p1).signalX,
      proof1.shareY,
      pqZkSignalX(p2).signalX,
      proof2.shareY
    )
    expect(directRec).not.toBeNull()
    expect(toHex(directRec!.sk32)).toBe(toHex(sk))
    expect(toHex(directRec!.skCommit32)).toBe(toHex(skc))

    // Bounded nullifier table admission gate
    const table = createPqZkNullifierTable(1)
    expect(
      admitPqZkSignal({
        table,
        activeMerkleRoot32: root8,
        depth: 8,
        activeEpoch: 6n,
        kSlotsPerEpoch: 64,
        roomId32: roomId,
        epoch: 7n,
        slot: 5,
        payloadDigest32: p1,
        nullifier32: proof1.nullifier32,
        shareY: proof1.shareY,
        proofBytes: proof1.proofBytes
      }).code
    ).toBe(PQ_ZK_DENY_EPOCH_MISMATCH)

    expect(
      admitPqZkSignal({
        table,
        activeMerkleRoot32: root8,
        depth: 8,
        activeEpoch: 7n,
        kSlotsPerEpoch: 5,
        roomId32: roomId,
        epoch: 7n,
        slot: 5,
        payloadDigest32: p1,
        nullifier32: proof1.nullifier32,
        shareY: proof1.shareY,
        proofBytes: proof1.proofBytes
      }).code
    ).toBe(PQ_ZK_DENY_SLOT_OUT_OF_RANGE)

    expect(
      admitPqZkSignal({
        table,
        activeMerkleRoot32: badRoot,
        depth: 8,
        activeEpoch: 7n,
        kSlotsPerEpoch: 64,
        roomId32: roomId,
        epoch: 7n,
        slot: 5,
        payloadDigest32: p1,
        nullifier32: proof1.nullifier32,
        shareY: proof1.shareY,
        proofBytes: proof1.proofBytes
      }).code
    ).toBe(PQ_ZK_DENY_INVALID_PROOF)

    expect(
      admitPqZkSignal({
        table,
        activeMerkleRoot32: new Uint8Array(31),
        depth: 8,
        activeEpoch: 7n,
        kSlotsPerEpoch: 64,
        roomId32: roomId,
        epoch: 7n,
        slot: 5,
        payloadDigest32: p1,
        nullifier32: proof1.nullifier32,
        shareY: proof1.shareY,
        proofBytes: proof1.proofBytes
      }).code
    ).toBe(PQ_ZK_DENY_INVALID_PARAMS)

    // Admit first valid signal
    const r1 = admitPqZkSignal({
      table,
      activeMerkleRoot32: root8,
      depth: 8,
      activeEpoch: 7n,
      kSlotsPerEpoch: 64,
      roomId32: roomId,
      epoch: 7n,
      slot: 5,
      payloadDigest32: p1,
      nullifier32: proof1.nullifier32,
      shareY: proof1.shareY,
      proofBytes: proof1.proofBytes
    })
    expect(r1).toEqual({ code: PQ_ZK_ADMIT_ALLOW, slashed: false })

    // Duplicate same signal -> DUPLICATE_SIGNAL without slash
    const rDup = admitPqZkSignal({
      table,
      activeMerkleRoot32: root8,
      depth: 8,
      activeEpoch: 7n,
      kSlotsPerEpoch: 64,
      roomId32: roomId,
      epoch: 7n,
      slot: 5,
      payloadDigest32: p1,
      nullifier32: proof1.nullifier32,
      shareY: proof1.shareY,
      proofBytes: proof1.proofBytes
    })
    expect(rDup).toEqual({ code: PQ_ZK_DENY_DUPLICATE_SIGNAL, slashed: false })

    // Double signal with p2 -> DOUBLE_SIGNAL + exact sk & sk_commit recovered!
    const rDouble = admitPqZkSignal({
      table,
      activeMerkleRoot32: root8,
      depth: 8,
      activeEpoch: 7n,
      kSlotsPerEpoch: 64,
      roomId32: roomId,
      epoch: 7n,
      slot: 5,
      payloadDigest32: p2,
      nullifier32: proof2.nullifier32,
      shareY: proof2.shareY,
      proofBytes: proof2.proofBytes
    })
    expect(rDouble.code).toBe(PQ_ZK_DENY_DOUBLE_SIGNAL)
    expect(rDouble.slashed).toBe(true)
    expect(toHex(rDouble.slashedSk32!)).toBe(toHex(sk))
    expect(toHex(rDouble.slashedCommit32!)).toBe(toHex(skc))

    // Depth-20 (2^20 members) full STARK prove, verify, and TABLE_FULL check
    const sibs20 = new Uint8Array(20 * 32)
    for (let d = 0; d < 20; d++) {
      for (let i = 0; i < 32; i++) sibs20[d * 32 + i] = (d * 23 + i * 11 + 3) & 0x7f
    }
    const leafIdx20 = 777777
    const root20 = pqZkStarkMerkleRoot(skc, leafIdx20, sibs20, 20)
    const proof20 = provePqZkMembership({
      sk32: sk,
      leafIndex: leafIdx20,
      siblings: sibs20,
      depth: 20,
      roomId32: roomId,
      epoch: 12n,
      slot: 0,
      kSlots: 64,
      payloadDigest32: p1,
      blindingSeed32: seed1
    })
    expect(
      verifyPqZkMembership({
        merkleRoot32: root20,
        depth: 20,
        roomId32: roomId,
        epoch: 12n,
        slot: 0,
        kSlots: 64,
        payloadDigest32: p1,
        nullifier32: proof20.nullifier32,
        shareY: proof20.shareY,
        proofBytes: proof20.proofBytes
      })
    ).toBe(true)

    expect(
      admitPqZkSignal({
        table,
        activeMerkleRoot32: root20,
        depth: 20,
        activeEpoch: 12n,
        kSlotsPerEpoch: 64,
        roomId32: roomId,
        epoch: 12n,
        slot: 0,
        payloadDigest32: p1,
        nullifier32: proof20.nullifier32,
        shareY: proof20.shareY,
        proofBytes: proof20.proofBytes
      }).code
    ).toBe(PQ_ZK_DENY_TABLE_FULL)
  })
})
