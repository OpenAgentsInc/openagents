/**
 * Hash-Based Post-Quantum ZK Membership & Sybil Resistance (`PQ-RLN`, RFC-003 §9).
 *
 * Strictly isomorphic pure ES2022 TypeScript (zero `.wasm`, zero `node:*`, zero `Buffer`)
 * with bit-for-bit parity against `#authority runtime/crypto/pq_zk_membership.coax`:
 *   - Zero elliptic curves, zero pairings, zero structured lattices (`CRYPTO_FAMILY_HASH_SYMMETRIC = 0x10`).
 *   - Goldilocks prime field `p = 2^64 - 2^32 + 1` (`0xFFFFFFFF00000001`).
 *   - Canonical RFC-003 §9.1 BLAKE3 primitives (`commitSecret`, `merkleParent`, `merkleRoot`,
 *     `deriveNullifier`, `deriveSlope`, `signalX`, `evalShare`, lossless 32-byte `recoverSecretOnDoubleSignal`).
 *   - Hash-only Poseidon2-Goldilocks algebraic RLN + real 1-perm-per-row DEEP-ALI / FRI-STARK
 *     (`provePqZkMembership`, `verifyPqZkMembership`, `PQ_ZK_PROOF_BYTES = 43040`).
 *   - Fail-closed bounded nullifier admission gate (`admitPqZkSignal`) with automatic
 *     cryptographic secret-recovery slashing on double-signal spam.
 */

import { blake3Hash, constantTimeEqual, writeU32Be, writeU64Be, zeroizeBytes } from "./e2ee-v3-primitives.ts"
import { concatBytes, utf8Encode } from "./sha256.ts"

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const PQ_ZK_CRYPTO_FAMILY_MASK = 0x10 as const // CRYPTO_FAMILY_HASH_SYMMETRIC only

export const PQ_ZK_GL_P = 0xffff_ffff_0000_0001n
export const PQ_ZK_GL_EPS = 0x0000_0000_ffff_ffffn
export const PQ_ZK_GL_INV2 = 0x7fff_ffff_8000_0001n
export const PQ_ZK_GL_GEN = 7n
export const PQ_ZK_GL_ROOT32 = 0x1856_29dc_da58_878cn

export const PQ_ZK_MIN_DEPTH = 1
export const PQ_ZK_DEFAULT_DEPTH = 20
export const PQ_ZK_MAX_DEPTH = 20

const PQ_ZK_P2_WIDTH = 8
const PQ_ZK_P2_FULL_HALF = 4
const PQ_ZK_P2_PARTIAL = 22
const PQ_ZK_P2_ROUNDS = 30

const PQ_ZK_DOM_COMMIT = 0x6f61_7a6b_726c_6e01n
const PQ_ZK_DOM_NULLIFIER = 0x6f61_7a6b_726c_6e02n
const PQ_ZK_DOM_SLOPE = 0x6f61_7a6b_726c_6e03n
const PQ_ZK_P2_DIAG: ReadonlyArray<bigint> = [1n, 2n, 3n, 5n, 7n, 11n, 13n, 17n]

export const PQ_ZK_PROOF_MAGIC = new Uint8Array([0x4f, 0x41, 0x5a, 0x4b]) // "OAZK"
export const PQ_ZK_PROOF_VERSION = 1

export const PQ_ZK_STARK_N = 64
export const PQ_ZK_STARK_LOG_N = 6
export const PQ_ZK_STARK_BLOWUP = 8
export const PQ_ZK_STARK_LDE_LEN = 512
export const PQ_ZK_STARK_LOG_LDE = 9
export const PQ_ZK_STARK_COLS = 110
export const PQ_ZK_STARK_Q_CHUNKS = 8
export const PQ_ZK_STARK_ZK_BLIND = 18
export const PQ_ZK_STARK_FRI_ROUNDS = 5
export const PQ_ZK_STARK_FINAL_LEN = 3
export const PQ_ZK_STARK_QUERIES = 16

export const PQ_ZK_PROOF_HDR_BYTES = 8
export const PQ_ZK_PROOF_OOD_BYTES = 1824
export const PQ_ZK_PROOF_FRI_R_OFF = 1896
export const PQ_ZK_PROOF_FIN_OFF = 2056
export const PQ_ZK_PROOF_QRY_OFF = 2080
export const PQ_ZK_PROOF_QUERY_BYTES = 2560
export const PQ_ZK_PROOF_BYTES = 43_040

const COL_IN0 = 0
const COL_F4 = 32
const COL_WP0 = 40
const COL_F27 = 62
const COL_F28 = 70
const COL_F29 = 78
const COL_OUT0 = 86
const COL_SK0 = 94
const COL_SKC0 = 98
const COL_B = 102
const COL_RB = 103
const COL_RB2 = 104
const COL_ACC = 105
const COL_ACC2 = 106
const COL_ISM = 107
const COL_ISR = 108
const COL_ISDM = 109

export const PQ_ZK_ADMIT_ALLOW = 0 as const
export const PQ_ZK_DENY_INVALID_PARAMS = 1 as const
export const PQ_ZK_DENY_SLOT_OUT_OF_RANGE = 2 as const
export const PQ_ZK_DENY_EPOCH_MISMATCH = 3 as const
export const PQ_ZK_DENY_INVALID_PROOF = 4 as const
export const PQ_ZK_DENY_DUPLICATE_SIGNAL = 5 as const
export const PQ_ZK_DENY_DOUBLE_SIGNAL = 6 as const
export const PQ_ZK_DENY_TABLE_FULL = 7 as const

export type PqZkAdmitCode =
  | typeof PQ_ZK_ADMIT_ALLOW
  | typeof PQ_ZK_DENY_INVALID_PARAMS
  | typeof PQ_ZK_DENY_SLOT_OUT_OF_RANGE
  | typeof PQ_ZK_DENY_EPOCH_MISMATCH
  | typeof PQ_ZK_DENY_INVALID_PROOF
  | typeof PQ_ZK_DENY_DUPLICATE_SIGNAL
  | typeof PQ_ZK_DENY_DOUBLE_SIGNAL
  | typeof PQ_ZK_DENY_TABLE_FULL

export type GoldilocksLimbs4 = readonly [bigint, bigint, bigint, bigint]

export interface PqZkShareEvaluation {
  readonly signalX: bigint
  readonly shareY: GoldilocksLimbs4
}

export interface PqZkRecoveredSecret {
  readonly sk32: Uint8Array
  readonly skCommit32: Uint8Array
}

export interface PqZkMembershipProof {
  readonly nullifier32: Uint8Array
  readonly shareY: GoldilocksLimbs4
  readonly proofBytes: Uint8Array
}

export interface PqZkNullifierEntry {
  readonly roomId32: Uint8Array
  readonly epoch: bigint
  readonly slot: number
  readonly nullifier32: Uint8Array
  readonly signalX: bigint
  readonly shareY: GoldilocksLimbs4
}

export interface PqZkNullifierTable {
  readonly capacity: number
  readonly entries: Array<PqZkNullifierEntry>
}

export interface PqZkAdmitResult {
  readonly code: PqZkAdmitCode
  readonly slashed: boolean
  readonly slashedSk32?: Uint8Array | undefined
  readonly slashedCommit32?: Uint8Array | undefined
}

// ---------------------------------------------------------------------------
// Little-Endian u64 Byte Helpers
// ---------------------------------------------------------------------------

const readU64Le = (buf: Uint8Array, offset: number): bigint => {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 8)
  return view.getBigUint64(0, true)
}

const writeU64LeInto = (buf: Uint8Array, offset: number, value: bigint): void => {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 8)
  view.setBigUint64(0, value, true)
}

// ---------------------------------------------------------------------------
// 1. Goldilocks Prime Field (p = 2^64 - 2^32 + 1)
// ---------------------------------------------------------------------------

export const glReduce = (v: bigint): bigint => {
  const r = v % PQ_ZK_GL_P
  return r < 0n ? r + PQ_ZK_GL_P : r
}

export const glAdd = (a: bigint, b: bigint): bigint => {
  const s = a + b
  return s >= PQ_ZK_GL_P ? s - PQ_ZK_GL_P : s
}

export const glSub = (a: bigint, b: bigint): bigint => (a >= b ? a - b : PQ_ZK_GL_P - (b - a))

export const glMul = (a: bigint, b: bigint): bigint => (a * b) % PQ_ZK_GL_P

export const glPow = (base: bigint, exponent: bigint): bigint => {
  let res = 1n
  let b = glReduce(base)
  let e = exponent
  while (e > 0n) {
    if ((e & 1n) === 1n) res = (res * b) % PQ_ZK_GL_P
    b = (b * b) % PQ_ZK_GL_P
    e >>= 1n
  }
  return res
}

export const glInv = (a: bigint): bigint => {
  const r = glReduce(a)
  return r === 0n ? 0n : glPow(r, PQ_ZK_GL_P - 2n)
}

export const glRootOfUnity = (logN: number): bigint => {
  if (!Number.isInteger(logN) || logN < 0 || logN > 32) return 0n
  let w = PQ_ZK_GL_ROOT32
  for (let i = 0; i < 32 - logN; i++) {
    w = (w * w) % PQ_ZK_GL_P
  }
  return w
}

const glBatchInv = (vals: ReadonlyArray<bigint>): Array<bigint> => {
  const n = vals.length
  const pref = new Array<bigint>(n)
  pref[0] = vals[0]!
  for (let i = 1; i < n; i++) {
    pref[i] = (pref[i - 1]! * vals[i]!) % PQ_ZK_GL_P
  }
  const out = new Array<bigint>(n)
  let invAcc = glInv(pref[n - 1]!)
  for (let i = n - 1; i >= 1; i--) {
    out[i] = (invAcc * pref[i - 1]!) % PQ_ZK_GL_P
    invAcc = (invAcc * vals[i]!) % PQ_ZK_GL_P
  }
  out[0] = invAcc
  return out
}

const glPow7 = (x: bigint): bigint => {
  const x2 = (x * x) % PQ_ZK_GL_P
  const x3 = (x2 * x) % PQ_ZK_GL_P
  const x6 = (x3 * x3) % PQ_ZK_GL_P
  return (x6 * x) % PQ_ZK_GL_P
}

export const bytes32ToLimbs4 = (in32: Uint8Array): GoldilocksLimbs4 => {
  if (in32.length !== 32) throw new RangeError(`Expected 32 bytes (got ${in32.length})`)
  return [
    glReduce(readU64Le(in32, 0)),
    glReduce(readU64Le(in32, 8)),
    glReduce(readU64Le(in32, 16)),
    glReduce(readU64Le(in32, 24))
  ]
}

export const bytes32ToLimbs4Strict = (in32: Uint8Array): GoldilocksLimbs4 | null => {
  if (in32.length !== 32) return null
  const l0 = readU64Le(in32, 0)
  const l1 = readU64Le(in32, 8)
  const l2 = readU64Le(in32, 16)
  const l3 = readU64Le(in32, 24)
  if (l0 >= PQ_ZK_GL_P || l1 >= PQ_ZK_GL_P || l2 >= PQ_ZK_GL_P || l3 >= PQ_ZK_GL_P) {
    return null
  }
  return [l0, l1, l2, l3]
}

export const limbs4ToBytes32 = (limbs: GoldilocksLimbs4): Uint8Array => {
  const out = new Uint8Array(32)
  writeU64LeInto(out, 0, limbs[0])
  writeU64LeInto(out, 8, limbs[1])
  writeU64LeInto(out, 16, limbs[2])
  writeU64LeInto(out, 24, limbs[3])
  return out
}

// ---------------------------------------------------------------------------
// 2. Canonical RFC-003 §9.1 BLAKE3 Primitives
// ---------------------------------------------------------------------------

const LBL_COMMIT = utf8Encode("oa.zk.rln.v1.commit")
const LBL_MERKLE = utf8Encode("oa.zk.rln.v1.merkle")
const LBL_NULLIFIER = utf8Encode("oa.zk.rln.v1.nullifier")
const LBL_SLOPE = utf8Encode("oa.zk.rln.v1.slope")
const LBL_SIGNAL = utf8Encode("oa.zk.rln.v1.signal")
const LBL_P2_RC = utf8Encode("oa.zk.rln.v1.p2.rc")
const LBL_FRI_NODE = utf8Encode("oa.zk.rln.v1.fri.node")
const LBL_TRC_LEAF = utf8Encode("oa.zk.rln.v1.trc.leaf")
const LBL_QUO_LEAF = utf8Encode("oa.zk.rln.v1.quo.leaf")
const LBL_FRI_LEAF = utf8Encode("oa.zk.rln.v1.fri.leaf")
const LBL_BLIND = utf8Encode("oa.zk.rln.v1.blind")

export const pqZkCommitSecret = (sk32: Uint8Array): Uint8Array => {
  if (sk32.length !== 32) throw new RangeError("sk32 must be 32 bytes")
  const buf = concatBytes(LBL_COMMIT, sk32)
  try {
    return blake3Hash(buf, 32)
  } finally {
    zeroizeBytes(buf)
  }
}

export const pqZkMerkleParent = (left32: Uint8Array, right32: Uint8Array): Uint8Array => {
  if (left32.length !== 32 || right32.length !== 32) {
    throw new RangeError("Merkle children must each be 32 bytes")
  }
  return blake3Hash(concatBytes(LBL_MERKLE, left32, right32), 32)
}

export const pqZkMerkleRoot = (
  leaf32: Uint8Array,
  leafIndex: number,
  siblings: Uint8Array,
  depth: number
): Uint8Array => {
  if (leaf32.length !== 32) throw new RangeError("leaf32 must be 32 bytes")
  if (!Number.isInteger(depth) || depth < PQ_ZK_MIN_DEPTH || depth > PQ_ZK_MAX_DEPTH) {
    throw new RangeError(`Merkle depth must be in [${PQ_ZK_MIN_DEPTH}..${PQ_ZK_MAX_DEPTH}]`)
  }
  if (siblings.length !== depth * 32) {
    throw new RangeError(`Expected ${depth * 32} sibling bytes (got ${siblings.length})`)
  }
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= 1 << depth) {
    throw new RangeError(`leafIndex ${leafIndex} out of range for depth ${depth}`)
  }
  let cur: Uint8Array = new Uint8Array(leaf32)
  for (let d = 0; d < depth; d++) {
    const sib = siblings.subarray(d * 32, (d + 1) * 32)
    const isRight = ((leafIndex >>> d) & 1) === 1
    cur = isRight ? pqZkMerkleParent(sib, cur) : pqZkMerkleParent(cur, sib)
  }
  return cur
}

export const pqZkDeriveNullifier = (
  skCommit32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number
): Uint8Array => {
  if (skCommit32.length !== 32 || roomId32.length !== 32) {
    throw new RangeError("skCommit32 and roomId32 must be 32 bytes")
  }
  return blake3Hash(concatBytes(LBL_NULLIFIER, skCommit32, roomId32, writeU64Be(epoch), writeU32Be(slot)), 32)
}

export const pqZkDeriveSlope = (
  sk32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number
): Uint8Array => {
  if (sk32.length !== 32 || roomId32.length !== 32) {
    throw new RangeError("sk32 and roomId32 must be 32 bytes")
  }
  const buf = concatBytes(LBL_SLOPE, sk32, roomId32, writeU64Be(epoch), writeU32Be(slot))
  try {
    return blake3Hash(buf, 32)
  } finally {
    zeroizeBytes(buf)
  }
}

export const pqZkSignalX = (
  payloadDigest32: Uint8Array
): { readonly signalX: bigint; readonly signalHash32: Uint8Array } => {
  if (payloadDigest32.length !== 32) throw new RangeError("payloadDigest32 must be 32 bytes")
  const signalHash32 = blake3Hash(concatBytes(LBL_SIGNAL, payloadDigest32), 32)
  return { signalX: glReduce(readU64Le(signalHash32, 0)), signalHash32 }
}

export const pqZkEvalShare = (
  sk32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number,
  payloadDigest32: Uint8Array
): PqZkShareEvaluation => {
  const slope32 = pqZkDeriveSlope(sk32, roomId32, epoch, slot)
  try {
    const a0 = bytes32ToLimbs4(sk32)
    const a1 = bytes32ToLimbs4(slope32)
    const { signalX } = pqZkSignalX(payloadDigest32)
    return {
      signalX,
      shareY: [
        glAdd(a0[0], glMul(a1[0], signalX)),
        glAdd(a0[1], glMul(a1[1], signalX)),
        glAdd(a0[2], glMul(a1[2], signalX)),
        glAdd(a0[3], glMul(a1[3], signalX))
      ]
    }
  } finally {
    zeroizeBytes(slope32)
  }
}

const interpolateA0 = (
  x1: bigint,
  y1: GoldilocksLimbs4,
  x2: bigint,
  y2: GoldilocksLimbs4
): GoldilocksLimbs4 | null => {
  if (x1 < 0n || x1 >= PQ_ZK_GL_P || x2 < 0n || x2 >= PQ_ZK_GL_P || x1 === x2) return null
  for (let i = 0; i < 4; i++) {
    if (y1[i]! < 0n || y1[i]! >= PQ_ZK_GL_P || y2[i]! < 0n || y2[i]! >= PQ_ZK_GL_P) return null
  }
  const invDx = glInv(glSub(x2, x1))
  const a0: Array<bigint> = [0n, 0n, 0n, 0n]
  for (let i = 0; i < 4; i++) {
    const dy = glSub(y2[i]!, y1[i]!)
    const a1 = glMul(dy, invDx)
    a0[i] = glSub(y1[i]!, glMul(a1, x1))
  }
  return [a0[0]!, a0[1]!, a0[2]!, a0[3]!]
}

export const pqZkRecoverSecretOnDoubleSignal = (
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number,
  nullifier32: Uint8Array,
  x1: bigint,
  y1: GoldilocksLimbs4,
  x2: bigint,
  y2: GoldilocksLimbs4
): PqZkRecoveredSecret | null => {
  if (roomId32.length !== 32 || nullifier32.length !== 32) return null
  const a0 = interpolateA0(x1, y1, x2, y2)
  if (!a0) return null
  const candSk = new Uint8Array(32)
  for (let mask = 0; mask < 16; mask++) {
    let validMask = true
    for (let i = 0; i < 4; i++) {
      const addP = ((mask >>> i) & 1) === 1
      if (addP && a0[i]! >= PQ_ZK_GL_EPS) {
        validMask = false
        break
      }
      const limb = addP ? a0[i]! + PQ_ZK_GL_P : a0[i]!
      writeU64LeInto(candSk, i * 8, limb)
    }
    if (!validMask) continue
    const candCommit = pqZkCommitSecret(candSk)
    const candNull = pqZkDeriveNullifier(candCommit, roomId32, epoch, slot)
    if (constantTimeEqual(candNull, nullifier32)) {
      return { sk32: new Uint8Array(candSk), skCommit32: candCommit }
    }
  }
  zeroizeBytes(candSk)
  return null
}

// ---------------------------------------------------------------------------
// 3. Poseidon2-Goldilocks Algebraic Hash (t = 8)
// ---------------------------------------------------------------------------

const P2_RC_CACHE: Array<Array<bigint>> = (() => {
  const table: Array<Array<bigint>> = []
  for (let r = 0; r < PQ_ZK_P2_ROUNDS; r++) {
    const row = new Array<bigint>(PQ_ZK_P2_WIDTH).fill(0n)
    for (let lane = 0; lane < PQ_ZK_P2_WIDTH; lane++) {
      if (r >= PQ_ZK_P2_FULL_HALF && r < PQ_ZK_P2_FULL_HALF + PQ_ZK_P2_PARTIAL && lane !== 0) {
        row[lane] = 0n
      } else {
        const h = blake3Hash(concatBytes(LBL_P2_RC, writeU32Be(r), writeU32Be(lane)), 32)
        row[lane] = glReduce(readU64Le(h, 0))
      }
    }
    table.push(row)
  }
  return table
})()

const p2M4 = (st: Array<bigint>, off: number): void => {
  const x0 = st[off]!
  const x1 = st[off + 1]!
  const x2 = st[off + 2]!
  const x3 = st[off + 3]!
  const t01 = glAdd(x0, x1)
  const t23 = glAdd(x2, x3)
  const t0123 = glAdd(t01, t23)
  const t01123 = glAdd(t0123, x1)
  const t01233 = glAdd(t0123, x3)
  const x0_2 = glAdd(x0, x0)
  const x1_2 = glAdd(x1, x1)
  const x2_2 = glAdd(x2, x2)
  const x3_2 = glAdd(x3, x3)
  st[off] = glAdd(glAdd(t01123, glAdd(x0_2, x0_2)), glAdd(glAdd(x1_2, x1_2), glAdd(x1, x3_2)))
  st[off + 1] = glAdd(glAdd(t01123, glAdd(x0_2, x0)), glAdd(x1_2, x1_2))
  st[off + 2] = glAdd(glAdd(t01233, glAdd(x2_2, x2_2)), glAdd(glAdd(x3_2, x3_2), glAdd(x3, x1_2)))
  st[off + 3] = glAdd(glAdd(t01233, glAdd(x2_2, x2)), glAdd(x3_2, x3_2))
}

const p2ExternalLinear = (st: Array<bigint>): void => {
  p2M4(st, 0)
  p2M4(st, 4)
  for (let k = 0; k < 4; k++) {
    const s = glAdd(st[k]!, st[k + 4]!)
    st[k] = glAdd(st[k]!, s)
    st[k + 4] = glAdd(st[k + 4]!, s)
  }
}

const p2InternalLinear = (st: Array<bigint>): void => {
  let sum = 0n
  for (let i = 0; i < PQ_ZK_P2_WIDTH; i++) sum = glAdd(sum, st[i]!)
  for (let i = 0; i < PQ_ZK_P2_WIDTH; i++) {
    st[i] = glAdd(sum, glMul(PQ_ZK_P2_DIAG[i]!, st[i]!))
  }
}

const p2StepFull = (st: Array<bigint>, rc8: ReadonlyArray<bigint>): void => {
  for (let i = 0; i < PQ_ZK_P2_WIDTH; i++) {
    st[i] = glPow7(glAdd(st[i]!, rc8[i]!))
  }
  p2ExternalLinear(st)
}

const p2StepPartial = (st: Array<bigint>, rc0: bigint): void => {
  st[0] = glPow7(glAdd(st[0]!, rc0))
  p2InternalLinear(st)
}

const p2Perm = (st: Array<bigint>): void => {
  for (let r = 0; r < PQ_ZK_P2_ROUNDS; r++) {
    if (r < PQ_ZK_P2_FULL_HALF || r >= PQ_ZK_P2_FULL_HALF + PQ_ZK_P2_PARTIAL) {
      p2StepFull(st, P2_RC_CACHE[r]!)
    } else {
      p2StepPartial(st, P2_RC_CACHE[r]![0]!)
    }
  }
}

export const pqZkStarkCommitSecret = (sk32: Uint8Array): Uint8Array => {
  const a0 = bytes32ToLimbs4(sk32)
  const st = [a0[0], a0[1], a0[2], a0[3], PQ_ZK_DOM_COMMIT, 0n, 0n, 0n]
  p2Perm(st)
  return limbs4ToBytes32([
    glAdd(st[0]!, a0[0]),
    glAdd(st[1]!, a0[1]),
    glAdd(st[2]!, a0[2]),
    glAdd(st[3]!, a0[3])
  ])
}

export const pqZkStarkMerkleParent = (left32: Uint8Array, right32: Uint8Array): Uint8Array => {
  const left4 = bytes32ToLimbs4Strict(left32)
  const right4 = bytes32ToLimbs4Strict(right32)
  if (!left4 || !right4) throw new RangeError("Poseidon2 Merkle children must be 32-byte canonical Goldilocks limbs")
  const st = [left4[0], left4[1], left4[2], left4[3], right4[0], right4[1], right4[2], right4[3]]
  p2Perm(st)
  return limbs4ToBytes32([
    glAdd(st[0]!, left4[0]),
    glAdd(st[1]!, left4[1]),
    glAdd(st[2]!, left4[2]),
    glAdd(st[3]!, left4[3])
  ])
}

export const pqZkStarkMerkleRoot = (
  leaf32: Uint8Array,
  leafIndex: number,
  siblings: Uint8Array,
  depth: number
): Uint8Array => {
  if (!bytes32ToLimbs4Strict(leaf32)) throw new RangeError("leaf32 must be 32-byte canonical Goldilocks limbs")
  if (!Number.isInteger(depth) || depth < PQ_ZK_MIN_DEPTH || depth > PQ_ZK_MAX_DEPTH) {
    throw new RangeError(`Merkle depth must be in [${PQ_ZK_MIN_DEPTH}..${PQ_ZK_MAX_DEPTH}]`)
  }
  if (siblings.length !== depth * 32) {
    throw new RangeError(`Expected ${depth * 32} sibling bytes (got ${siblings.length})`)
  }
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= 1 << depth) {
    throw new RangeError(`leafIndex ${leafIndex} out of range for depth ${depth}`)
  }
  let cur: Uint8Array = new Uint8Array(leaf32)
  for (let d = 0; d < depth; d++) {
    const sib = siblings.subarray(d * 32, (d + 1) * 32)
    const isRight = ((leafIndex >>> d) & 1) === 1
    cur = isRight ? pqZkStarkMerkleParent(sib, cur) : pqZkStarkMerkleParent(cur, sib)
  }
  return cur
}

const starkSponge2Perm = (
  in4: GoldilocksLimbs4,
  dom: bigint,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number
): GoldilocksLimbs4 => {
  const room4 = bytes32ToLimbs4(roomId32)
  const st = [in4[0], in4[1], in4[2], in4[3], dom, glReduce(BigInt(epoch)), BigInt(slot >>> 0), 0n]
  p2Perm(st)
  for (let i = 0; i < 4; i++) st[i] = glAdd(st[i]!, room4[i]!)
  p2Perm(st)
  return [st[0]!, st[1]!, st[2]!, st[3]!]
}

export const pqZkStarkDeriveNullifier = (
  skCommit32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number
): Uint8Array => {
  const skc4 = bytes32ToLimbs4Strict(skCommit32)
  if (!skc4) throw new RangeError("skCommit32 must be canonical Goldilocks limbs")
  return limbs4ToBytes32(starkSponge2Perm(skc4, PQ_ZK_DOM_NULLIFIER, roomId32, epoch, slot))
}

export const pqZkStarkDeriveSlope = (
  sk32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number
): GoldilocksLimbs4 => starkSponge2Perm(bytes32ToLimbs4(sk32), PQ_ZK_DOM_SLOPE, roomId32, epoch, slot)

export const pqZkStarkEvalShare = (
  sk32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number,
  payloadDigest32: Uint8Array
): PqZkShareEvaluation => {
  const a0 = bytes32ToLimbs4(sk32)
  const a1 = pqZkStarkDeriveSlope(sk32, roomId32, epoch, slot)
  const { signalX } = pqZkSignalX(payloadDigest32)
  return {
    signalX,
    shareY: [
      glAdd(a0[0], glMul(a1[0], signalX)),
      glAdd(a0[1], glMul(a1[1], signalX)),
      glAdd(a0[2], glMul(a1[2], signalX)),
      glAdd(a0[3], glMul(a1[3], signalX))
    ]
  }
}

export const pqZkStarkRecoverSecretOnDoubleSignal = (
  roomId32: Uint8Array,
  epoch: bigint | number,
  slot: number,
  nullifier32: Uint8Array,
  x1: bigint,
  y1: GoldilocksLimbs4,
  x2: bigint,
  y2: GoldilocksLimbs4
): PqZkRecoveredSecret | null => {
  if (roomId32.length !== 32 || nullifier32.length !== 32) return null
  const a0 = interpolateA0(x1, y1, x2, y2)
  if (!a0) return null
  const candSk = limbs4ToBytes32(a0)
  const candCommit = pqZkStarkCommitSecret(candSk)
  const candNull = pqZkStarkDeriveNullifier(candCommit, roomId32, epoch, slot)
  if (!constantTimeEqual(candNull, nullifier32)) {
    zeroizeBytes(candSk)
    return null
  }
  return { sk32: candSk, skCommit32: candCommit }
}

// ---------------------------------------------------------------------------
// 4. Goldilocks Radix-2 NTT
// ---------------------------------------------------------------------------

const bitrev = (x: number, logN: number): number => {
  let r = 0
  let v = x
  for (let i = 0; i < logN; i++) {
    r = (r << 1) | (v & 1)
    v >>>= 1
  }
  return r
}

export const pqZkNtt = (a: Array<bigint>, logN: number, inverse: boolean): void => {
  const n = 1 << logN
  for (let i = 0; i < n; i++) {
    const j = bitrev(i, logN)
    if (i < j) {
      const tmp = a[i]!
      a[i] = a[j]!
      a[j] = tmp
    }
  }
  let root = glRootOfUnity(logN)
  if (inverse) root = glInv(root)

  for (let span = 2; span <= n; span <<= 1) {
    const half = span >>> 1
    const wlen = glPow(root, BigInt(n / span))
    for (let i = 0; i < n; i += span) {
      let w = 1n
      for (let j = 0; j < half; j++) {
        const u = a[i + j]!
        const v = (a[i + j + half]! * w) % PQ_ZK_GL_P
        a[i + j] = glAdd(u, v)
        a[i + j + half] = glSub(u, v)
        w = (w * wlen) % PQ_ZK_GL_P
      }
    }
  }
  if (inverse) {
    const invN = glInv(BigInt(n))
    for (let i = 0; i < n; i++) {
      a[i] = (a[i]! * invN) % PQ_ZK_GL_P
    }
  }
}

const polyEval = (coeffs: ReadonlyArray<bigint>, x: bigint): bigint => {
  let acc = 0n
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = glAdd((acc * x) % PQ_ZK_GL_P, coeffs[i]!)
  }
  return acc
}

// ---------------------------------------------------------------------------
// 5. BLAKE3 Merkle Trees & Fiat-Shamir for FRI-STARK
// ---------------------------------------------------------------------------

const hashLeafU64 = (tag: Uint8Array, vals: ReadonlyArray<bigint>): Uint8Array => {
  const buf = new Uint8Array(tag.length + vals.length * 8)
  buf.set(tag, 0)
  for (let i = 0; i < vals.length; i++) {
    writeU64LeInto(buf, tag.length + i * 8, vals[i]!)
  }
  return blake3Hash(buf, 32)
}

const starkMerkleNode = (left32: Uint8Array, right32: Uint8Array): Uint8Array => {
  const buf = new Uint8Array(21 + 64)
  buf.set(LBL_FRI_NODE, 0)
  buf.set(left32, 21)
  buf.set(right32, 53)
  return blake3Hash(buf, 32)
}

const buildStarkMerkle = (leaves: ReadonlyArray<Uint8Array>): Array<Uint8Array> => {
  const n = leaves.length
  const nodes = new Array<Uint8Array>(2 * n)
  for (let i = 0; i < n; i++) nodes[n + i] = leaves[i]!
  for (let i = n - 1; i >= 1; i--) {
    nodes[i] = starkMerkleNode(nodes[2 * i]!, nodes[2 * i + 1]!)
  }
  return nodes
}

const verifyStarkMerkle = (
  leaf32: Uint8Array,
  index: number,
  path: Uint8Array,
  depth: number,
  expectedRoot32: Uint8Array
): boolean => {
  let cur = leaf32
  let idx = index
  for (let d = 0; d < depth; d++) {
    const sib = path.subarray(d * 32, (d + 1) * 32)
    cur = (idx & 1) === 0 ? starkMerkleNode(cur, sib) : starkMerkleNode(sib, cur)
    idx >>>= 1
  }
  return constantTimeEqual(cur, expectedRoot32)
}

const fsInit = (
  depth: number,
  merkleRoot32: Uint8Array,
  roomId32: Uint8Array,
  epoch: bigint,
  slot: number,
  kSlots: number,
  payloadDigest32: Uint8Array,
  nullifier32: Uint8Array,
  shareY: GoldilocksLimbs4
): Uint8Array => {
  const shareBytes = limbs4ToBytes32(shareY)
  return blake3Hash(
    concatBytes(
      utf8Encode("oa.zk.rln.v1.fs.init"),
      new Uint8Array([depth & 0xff]),
      merkleRoot32,
      roomId32,
      writeU64Be(epoch),
      writeU32Be(slot),
      writeU32Be(kSlots),
      payloadDigest32,
      nullifier32,
      shareBytes
    ),
    32
  )
}

const fsAbsorb = (tx: Uint8Array, tag19: string, data: Uint8Array): { readonly tx: Uint8Array; readonly ch: bigint } => {
  const nextTx = blake3Hash(concatBytes(utf8Encode(tag19), tx, data), 32)
  return { tx: nextTx, ch: glReduce(readU64Le(nextTx, 0)) }
}

const fsSampleZ = (tx: Uint8Array, rootQ: Uint8Array): { readonly tx: Uint8Array; readonly z: bigint } => {
  let step = fsAbsorb(tx, "oa.zk.rln.v1.fs.rq0", rootQ)
  const gPowL = glPow(PQ_ZK_GL_GEN, BigInt(PQ_ZK_STARK_LDE_LEN))
  while (
    step.ch === 0n ||
    glPow(step.ch, BigInt(PQ_ZK_STARK_N)) === 1n ||
    glPow(step.ch, BigInt(PQ_ZK_STARK_LDE_LEN)) === gPowL
  ) {
    step = fsAbsorb(step.tx, "oa.zk.rln.v1.fs.zre", step.tx)
  }
  return { tx: step.tx, z: step.ch }
}

// ---------------------------------------------------------------------------
// 6. 1-Perm-Per-Row AIR Evaluator & DEEP / FRI Folding
// ---------------------------------------------------------------------------

interface AirPublic {
  readonly depth: number
  readonly merkleRoot: GoldilocksLimbs4
  readonly roomId: GoldilocksLimbs4
  readonly epochGl: bigint
  readonly slot: bigint
  readonly diffSlot: bigint
  readonly signalX: bigint
  readonly nullifier: GoldilocksLimbs4
  readonly shareY: GoldilocksLimbs4
  readonly w: ReadonlyArray<bigint>
}

const makeAirW = (depth: number, omega: bigint): ReadonlyArray<bigint> => {
  const w1 = omega
  const w2 = glMul(w1, omega)
  const w3 = glMul(w2, omega)
  const w4 = glMul(w3, omega)
  const w32 = glPow(omega, 32n)
  const w63 = glInv(omega)
  const w31 = glMul(w32, w63)
  const wEnd = glPow(omega, BigInt(5 + depth - 1))
  return [w1, w2, w3, w4, w31, w32, wEnd, w63]
}

const evalQuotientAt = (
  pub: AirPublic,
  x: bigint,
  cur: ReadonlyArray<bigint>,
  nxt: ReadonlyArray<bigint>,
  alpha: bigint
): bigint => {
  let tAcc = 0n
  let apow = 1n
  const pushT = (c: bigint): void => {
    tAcc = glAdd(tAcc, glMul(apow, c))
    apow = glMul(apow, alpha)
  }

  // 1. Full rounds 0..3: in -> f1 -> f2 -> f3 -> f4
  for (let r = 0; r < 4; r++) {
    const st = cur.slice(r * 8, (r + 1) * 8)
    p2StepFull(st, P2_RC_CACHE[r]!)
    const dstOff = (r + 1) * 8
    for (let i = 0; i < 8; i++) pushT(glSub(cur[dstOff + i]!, st[i]!))
  }

  // 2. Partial rounds 4..25: wp[k] == (st[0] + rc)^7, then M_I linear layer
  const st = cur.slice(COL_F4, COL_F4 + 8)
  for (let k = 0; k < PQ_ZK_P2_PARTIAL; k++) {
    const sbox = glPow7(glAdd(st[0]!, P2_RC_CACHE[4 + k]![0]!))
    const wp = cur[COL_WP0 + k]!
    pushT(glSub(wp, sbox))
    st[0] = wp
    p2InternalLinear(st)
  }

  // 3. Final full rounds 26..29
  p2StepFull(st, P2_RC_CACHE[26]!)
  for (let i = 0; i < 8; i++) pushT(glSub(cur[COL_F27 + i]!, st[i]!))

  const st27 = cur.slice(COL_F27, COL_F27 + 8)
  p2StepFull(st27, P2_RC_CACHE[27]!)
  for (let i = 0; i < 8; i++) pushT(glSub(cur[COL_F28 + i]!, st27[i]!))

  const st28 = cur.slice(COL_F28, COL_F28 + 8)
  p2StepFull(st28, P2_RC_CACHE[28]!)
  for (let i = 0; i < 8; i++) pushT(glSub(cur[COL_F29 + i]!, st28[i]!))

  const st29 = cur.slice(COL_F29, COL_F29 + 8)
  p2StepFull(st29, P2_RC_CACHE[29]!)
  const isDm = cur[COL_ISDM]!
  for (let i = 0; i < 4; i++) {
    const wantOut = glAdd(st29[i]!, glMul(isDm, cur[COL_IN0 + i]!))
    pushT(glSub(cur[COL_OUT0 + i]!, wantOut))
  }
  for (let i = 4; i < 8; i++) pushT(glSub(cur[COL_OUT0 + i]!, st29[i]!))

  // 4. Binary constraints on b, rb, rb2
  const b = cur[COL_B]!
  const rb = cur[COL_RB]!
  const rb2 = cur[COL_RB2]!
  const oneMinusB = glSub(1n, b)
  pushT(glMul(b, glSub(b, 1n)))
  pushT(glMul(rb, glSub(rb, 1n)))
  pushT(glMul(rb2, glSub(rb2, 1n)))

  // 5. Range accumulator steps
  const isR = cur[COL_ISR]!
  const twoAccRb = glAdd(glAdd(cur[COL_ACC]!, cur[COL_ACC]!), rb)
  const twoAcc2Rb2 = glAdd(glAdd(cur[COL_ACC2]!, cur[COL_ACC2]!), rb2)
  pushT(glMul(isR, glSub(nxt[COL_ACC]!, twoAccRb)))
  pushT(glMul(isR, glSub(nxt[COL_ACC2]!, twoAcc2Rb2)))

  // 6. Merkle inter-row swap routing
  const swapSel = glMul(cur[COL_ISM]!, nxt[COL_ISM]!)
  for (let i = 0; i < 4; i++) {
    const lDiff = glSub(nxt[COL_IN0 + i]!, cur[COL_OUT0 + i]!)
    const rDiff = glSub(nxt[COL_IN0 + 4 + i]!, cur[COL_OUT0 + i]!)
    pushT(glMul(swapSel, glAdd(glMul(oneMinusB, lDiff), glMul(b, rDiff))))
  }

  // 7. Constant sk, skc & indicator step disciplines
  const dx0 = glSub(x, 1n)
  const dx1 = glSub(x, pub.w[0]!)
  const dx2 = glSub(x, pub.w[1]!)
  const dx3 = glSub(x, pub.w[2]!)
  const dx4 = glSub(x, pub.w[3]!)
  const dx31 = glSub(x, pub.w[4]!)
  const dx32 = glSub(x, pub.w[5]!)
  const dxEnd = glSub(x, pub.w[6]!)
  const dx63 = glSub(x, pub.w[7]!)

  for (let i = 0; i < 4; i++) {
    pushT(glMul(dx63, glSub(nxt[COL_SK0 + i]!, cur[COL_SK0 + i]!)))
    pushT(glMul(dx63, glSub(nxt[COL_SKC0 + i]!, cur[COL_SKC0 + i]!)))
  }
  const mSkip = glMul(dx4, glMul(dxEnd, dx63))
  pushT(glMul(mSkip, glSub(nxt[COL_ISM]!, cur[COL_ISM]!)))
  const dmSkip = glMul(dx0, mSkip)
  pushT(glMul(dmSkip, glSub(nxt[COL_ISDM]!, cur[COL_ISDM]!)))
  const rSkip = glMul(dx31, dx63)
  pushT(glMul(rSkip, glSub(nxt[COL_ISR]!, cur[COL_ISR]!)))

  const invD = glBatchInv([
    glSub(glPow(x, BigInt(PQ_ZK_STARK_N)), 1n),
    dx0,
    dx1,
    dx2,
    dx3,
    dx4,
    dx31,
    dx32,
    dxEnd
  ])

  let qTotal = glMul(tAcc, invD[0]!)
  const addBoundary = (terms: ReadonlyArray<bigint>, invDen: bigint): void => {
    let acc = 0n
    for (let i = 0; i < terms.length; i++) {
      acc = glAdd(acc, glMul(apow, terms[i]!))
      apow = glMul(apow, alpha)
    }
    qTotal = glAdd(qTotal, glMul(acc, invDen))
  }

  // Row 0
  const b0: Array<bigint> = []
  for (let i = 0; i < 4; i++) {
    b0.push(
      glSub(cur[COL_IN0 + i]!, cur[COL_SK0 + i]!),
      glSub(cur[COL_OUT0 + i]!, cur[COL_SKC0 + i]!),
      glSub(nxt[COL_IN0 + i]!, cur[COL_SKC0 + i]!)
    )
  }
  b0.push(
    glSub(cur[COL_IN0 + 4]!, PQ_ZK_DOM_COMMIT),
    cur[COL_IN0 + 5]!,
    cur[COL_IN0 + 6]!,
    cur[COL_IN0 + 7]!,
    glSub(nxt[COL_IN0 + 4]!, PQ_ZK_DOM_NULLIFIER),
    glSub(nxt[COL_IN0 + 5]!, pub.epochGl),
    glSub(nxt[COL_IN0 + 6]!, pub.slot),
    nxt[COL_IN0 + 7]!,
    glSub(cur[COL_ISDM]!, 1n),
    nxt[COL_ISDM]!,
    cur[COL_ISM]!,
    glSub(cur[COL_ISR]!, 1n),
    cur[COL_ACC]!,
    cur[COL_ACC2]!
  )
  addBoundary(b0, invD[1]!)

  // Row 1
  const b1: Array<bigint> = []
  for (let i = 0; i < 4; i++) {
    b1.push(
      glSub(nxt[COL_IN0 + i]!, glAdd(cur[COL_OUT0 + i]!, pub.roomId[i]!)),
      glSub(nxt[COL_IN0 + 4 + i]!, cur[COL_OUT0 + 4 + i]!)
    )
  }
  addBoundary(b1, invD[2]!)

  // Row 2
  const b2: Array<bigint> = []
  for (let i = 0; i < 4; i++) {
    b2.push(glSub(cur[COL_OUT0 + i]!, pub.nullifier[i]!), glSub(nxt[COL_IN0 + i]!, cur[COL_SK0 + i]!))
  }
  b2.push(
    glSub(nxt[COL_IN0 + 4]!, PQ_ZK_DOM_SLOPE),
    glSub(nxt[COL_IN0 + 5]!, pub.epochGl),
    glSub(nxt[COL_IN0 + 6]!, pub.slot),
    nxt[COL_IN0 + 7]!
  )
  addBoundary(b2, invD[3]!)

  // Row 3
  const b3: Array<bigint> = []
  for (let i = 0; i < 4; i++) {
    b3.push(
      glSub(nxt[COL_IN0 + i]!, glAdd(cur[COL_OUT0 + i]!, pub.roomId[i]!)),
      glSub(nxt[COL_IN0 + 4 + i]!, cur[COL_OUT0 + 4 + i]!)
    )
  }
  addBoundary(b3, invD[4]!)

  // Row 4
  const b4: Array<bigint> = []
  for (let i = 0; i < 4; i++) {
    const shareLhs = glAdd(cur[COL_SK0 + i]!, glMul(cur[COL_OUT0 + i]!, pub.signalX))
    const lDiff = glSub(nxt[COL_IN0 + i]!, cur[COL_SKC0 + i]!)
    const rDiff = glSub(nxt[COL_IN0 + 4 + i]!, cur[COL_SKC0 + i]!)
    b4.push(glSub(shareLhs, pub.shareY[i]!), glAdd(glMul(oneMinusB, lDiff), glMul(b, rDiff)))
  }
  b4.push(glSub(nxt[COL_ISM]!, 1n), glSub(nxt[COL_ISDM]!, 1n))
  addBoundary(b4, invD[5]!)

  // Row 31 & 32
  addBoundary([nxt[COL_ISR]!], invD[6]!)
  addBoundary([glSub(cur[COL_ACC]!, pub.slot), glSub(cur[COL_ACC2]!, pub.diffSlot)], invD[7]!)

  // Row r_end = 5 + D - 1
  const bEnd: Array<bigint> = []
  for (let i = 0; i < 4; i++) bEnd.push(glSub(cur[COL_OUT0 + i]!, pub.merkleRoot[i]!))
  bEnd.push(nxt[COL_ISM]!, nxt[COL_ISDM]!)
  addBoundary(bEnd, invD[8]!)

  return qTotal
}

const evalDeepAt = (
  x: bigint,
  tLeaf: ReadonlyArray<bigint>,
  qLeaf: ReadonlyArray<bigint>,
  oodTZ: ReadonlyArray<bigint>,
  oodTWz: ReadonlyArray<bigint>,
  oodQZ: ReadonlyArray<bigint>,
  z: bigint,
  wz: bigint,
  beta: bigint
): bigint => {
  const invXz = glInv(glSub(x, z))
  const invXwz = glInv(glSub(x, wz))
  let accZ = 0n
  let accWz = 0n
  let bpow = 1n
  for (let j = 0; j < PQ_ZK_STARK_COLS; j++) {
    accZ = glAdd(accZ, glMul(bpow, glSub(tLeaf[j]!, oodTZ[j]!)))
    bpow = glMul(bpow, beta)
  }
  for (let j = 0; j < PQ_ZK_STARK_COLS; j++) {
    accWz = glAdd(accWz, glMul(bpow, glSub(tLeaf[j]!, oodTWz[j]!)))
    bpow = glMul(bpow, beta)
  }
  for (let c = 0; c < PQ_ZK_STARK_Q_CHUNKS; c++) {
    accZ = glAdd(accZ, glMul(bpow, glSub(qLeaf[c]!, oodQZ[c]!)))
    bpow = glMul(bpow, beta)
  }
  return glAdd(glMul(accZ, invXz), glMul(accWz, invXwz))
}

const friFoldPair = (yLo: bigint, yHi: bigint, x: bigint, gamma: bigint): bigint => {
  const even = glMul(glAdd(yLo, yHi), PQ_ZK_GL_INV2)
  const odd = glMul(glSub(yLo, yHi), glMul(PQ_ZK_GL_INV2, glInv(x)))
  return glAdd(even, glMul(gamma, odd))
}

// ---------------------------------------------------------------------------
// 7. Zero-Knowledge Goldilocks FRI-STARK Prover & Verifier
// ---------------------------------------------------------------------------

const fillP2Row = (
  trace: Array<Array<bigint>>,
  row: number,
  init8: ReadonlyArray<bigint>,
  dm: boolean
): void => {
  const st = init8.slice(0, 8)
  for (let i = 0; i < 8; i++) trace[COL_IN0 + i]![row] = st[i]!
  for (let r = 0; r < 4; r++) {
    p2StepFull(st, P2_RC_CACHE[r]!)
    const dstOff = (r + 1) * 8
    for (let i = 0; i < 8; i++) trace[dstOff + i]![row] = st[i]!
  }
  for (let k = 0; k < PQ_ZK_P2_PARTIAL; k++) {
    const wp = glPow7(glAdd(st[0]!, P2_RC_CACHE[4 + k]![0]!))
    trace[COL_WP0 + k]![row] = wp
    st[0] = wp
    p2InternalLinear(st)
  }
  p2StepFull(st, P2_RC_CACHE[26]!)
  for (let i = 0; i < 8; i++) trace[COL_F27 + i]![row] = st[i]!
  p2StepFull(st, P2_RC_CACHE[27]!)
  for (let i = 0; i < 8; i++) trace[COL_F28 + i]![row] = st[i]!
  p2StepFull(st, P2_RC_CACHE[28]!)
  for (let i = 0; i < 8; i++) trace[COL_F29 + i]![row] = st[i]!
  p2StepFull(st, P2_RC_CACHE[29]!)
  if (dm) {
    trace[COL_ISDM]![row] = 1n
    for (let i = 0; i < 4; i++) st[i] = glAdd(st[i]!, init8[i]!)
  }
  for (let i = 0; i < 8; i++) trace[COL_OUT0 + i]![row] = st[i]!
}

export const provePqZkMembership = (input: {
  readonly sk32: Uint8Array
  readonly leafIndex: number
  readonly siblings: Uint8Array
  readonly depth: number
  readonly roomId32: Uint8Array
  readonly epoch: bigint | number
  readonly slot: number
  readonly kSlots: number
  readonly payloadDigest32: Uint8Array
  readonly blindingSeed32: Uint8Array
}): PqZkMembershipProof => {
  const { sk32, leafIndex, siblings, depth, roomId32, slot, kSlots, payloadDigest32, blindingSeed32 } = input
  const epoch = BigInt(input.epoch)
  if (sk32.length !== 32 || roomId32.length !== 32 || payloadDigest32.length !== 32 || blindingSeed32.length !== 32) {
    throw new RangeError("All 32-byte inputs must have length 32")
  }
  if (!Number.isInteger(depth) || depth < PQ_ZK_MIN_DEPTH || depth > PQ_ZK_MAX_DEPTH || siblings.length !== depth * 32) {
    throw new RangeError("Invalid Merkle depth or siblings length")
  }
  if (!Number.isInteger(kSlots) || kSlots <= 0 || !Number.isInteger(slot) || slot < 0 || slot >= kSlots) {
    throw new RangeError("Invalid slot or kSlots")
  }
  if (!Number.isInteger(leafIndex) || leafIndex < 0 || leafIndex >= 1 << depth) {
    throw new RangeError("leafIndex out of range for depth")
  }

  const skCommit32 = pqZkStarkCommitSecret(sk32)
  const merkleRoot32 = pqZkStarkMerkleRoot(skCommit32, leafIndex, siblings, depth)
  const nullifier32 = pqZkStarkDeriveNullifier(skCommit32, roomId32, epoch, slot)
  const { signalX, shareY } = pqZkStarkEvalShare(sk32, roomId32, epoch, slot, payloadDigest32)

  const sk4 = bytes32ToLimbs4(sk32)
  const skc4 = bytes32ToLimbs4Strict(skCommit32)!
  const room4 = bytes32ToLimbs4(roomId32)
  const root4 = bytes32ToLimbs4Strict(merkleRoot32)!
  const null4 = bytes32ToLimbs4Strict(nullifier32)!

  // 1. Build 64-row 1-perm-per-row trace
  const trace: Array<Array<bigint>> = Array.from({ length: PQ_ZK_STARK_COLS }, () =>
    new Array<bigint>(PQ_ZK_STARK_N).fill(0n)
  )
  for (let r = 0; r < PQ_ZK_STARK_N; r++) {
    for (let i = 0; i < 4; i++) {
      trace[COL_SK0 + i]![r] = sk4[i]!
      trace[COL_SKC0 + i]![r] = skc4[i]!
    }
  }
  const diffSlot = kSlots - 1 - slot
  let acc = 0n
  let acc2 = 0n
  for (let i = 0; i < 32; i++) {
    const b1 = BigInt((slot >>> (31 - i)) & 1)
    const b2 = BigInt((diffSlot >>> (31 - i)) & 1)
    trace[COL_RB]![i] = b1
    trace[COL_RB2]![i] = b2
    trace[COL_ACC]![i] = acc
    trace[COL_ACC2]![i] = acc2
    trace[COL_ISR]![i] = 1n
    acc = (acc << 1n) | b1
    acc2 = (acc2 << 1n) | b2
  }
  trace[COL_ACC]![32] = acc
  trace[COL_ACC2]![32] = acc2

  const epochGl = glReduce(epoch)
  fillP2Row(trace, 0, [sk4[0], sk4[1], sk4[2], sk4[3], PQ_ZK_DOM_COMMIT, 0n, 0n, 0n], true)
  fillP2Row(trace, 1, [skc4[0], skc4[1], skc4[2], skc4[3], PQ_ZK_DOM_NULLIFIER, epochGl, BigInt(slot), 0n], false)
  fillP2Row(
    trace,
    2,
    [
      glAdd(trace[COL_OUT0]![1]!, room4[0]),
      glAdd(trace[COL_OUT0 + 1]![1]!, room4[1]),
      glAdd(trace[COL_OUT0 + 2]![1]!, room4[2]),
      glAdd(trace[COL_OUT0 + 3]![1]!, room4[3]),
      trace[COL_OUT0 + 4]![1]!,
      trace[COL_OUT0 + 5]![1]!,
      trace[COL_OUT0 + 6]![1]!,
      trace[COL_OUT0 + 7]![1]!
    ],
    false
  )
  fillP2Row(trace, 3, [sk4[0], sk4[1], sk4[2], sk4[3], PQ_ZK_DOM_SLOPE, epochGl, BigInt(slot), 0n], false)
  fillP2Row(
    trace,
    4,
    [
      glAdd(trace[COL_OUT0]![3]!, room4[0]),
      glAdd(trace[COL_OUT0 + 1]![3]!, room4[1]),
      glAdd(trace[COL_OUT0 + 2]![3]!, room4[2]),
      glAdd(trace[COL_OUT0 + 3]![3]!, room4[3]),
      trace[COL_OUT0 + 4]![3]!,
      trace[COL_OUT0 + 5]![3]!,
      trace[COL_OUT0 + 6]![3]!,
      trace[COL_OUT0 + 7]![3]!
    ],
    false
  )

  let curNode: Array<bigint> = [skc4[0], skc4[1], skc4[2], skc4[3]]
  for (let d = 0; d < depth; d++) {
    const bit = (leafIndex >>> d) & 1
    trace[COL_B]![4 + d] = BigInt(bit)
    const sib4 = bytes32ToLimbs4Strict(siblings.subarray(d * 32, (d + 1) * 32))
    if (!sib4) throw new RangeError("Merkle sibling must be canonical Goldilocks limbs")
    const init8 = bit === 0 ? [...curNode, ...sib4] : [...sib4, ...curNode]
    const row = 5 + d
    trace[COL_ISM]![row] = 1n
    fillP2Row(trace, row, init8, true)
    curNode = [
      trace[COL_OUT0]![row]!,
      trace[COL_OUT0 + 1]![row]!,
      trace[COL_OUT0 + 2]![row]!,
      trace[COL_OUT0 + 3]![row]!
    ]
  }
  const zero8 = [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]
  for (let r = 5 + depth; r < PQ_ZK_STARK_N; r++) fillP2Row(trace, r, zero8, false)

  // 2. Interpolate, blind with R_c(X) * (X^64 - 1), and compute 512-point coset LDE
  const tracePolys: Array<Array<bigint>> = []
  const ldeT: Array<Array<bigint>> = []
  for (let c = 0; c < PQ_ZK_STARK_COLS; c++) {
    const col = trace[c]!
    pqZkNtt(col, PQ_ZK_STARK_LOG_N, true)
    const blindXof = blake3Hash(concatBytes(LBL_BLIND, blindingSeed32, writeU32Be(c)), PQ_ZK_STARK_ZK_BLIND * 8)
    const poly = new Array<bigint>(PQ_ZK_STARK_N + PQ_ZK_STARK_ZK_BLIND).fill(0n)
    for (let i = 0; i < PQ_ZK_STARK_N; i++) poly[i] = col[i]!
    for (let i = 0; i < PQ_ZK_STARK_ZK_BLIND; i++) {
      const rCoeff = glReduce(readU64Le(blindXof, i * 8))
      poly[i] = glSub(poly[i]!, rCoeff)
      poly[PQ_ZK_STARK_N + i] = rCoeff
    }
    tracePolys.push(poly)

    const evals = new Array<bigint>(PQ_ZK_STARK_LDE_LEN).fill(0n)
    let gPow = 1n
    for (let i = 0; i < poly.length; i++) {
      evals[i] = glMul(poly[i]!, gPow)
      gPow = glMul(gPow, PQ_ZK_GL_GEN)
    }
    pqZkNtt(evals, PQ_ZK_STARK_LOG_LDE, false)
    ldeT.push(evals)
  }

  // 3. Commit Trace Merkle tree (512 leaves)
  const tLeaves = new Array<Uint8Array>(PQ_ZK_STARK_LDE_LEN)
  const tRow = new Array<bigint>(PQ_ZK_STARK_COLS)
  for (let j = 0; j < PQ_ZK_STARK_LDE_LEN; j++) {
    for (let c = 0; c < PQ_ZK_STARK_COLS; c++) tRow[c] = ldeT[c]![j]!
    tLeaves[j] = hashLeafU64(LBL_TRC_LEAF, tRow)
  }
  const merkleT = buildStarkMerkle(tLeaves)
  const rootT = merkleT[1]!

  // 4. Fiat-Shamir
  let tx = fsInit(depth, merkleRoot32, roomId32, epoch, slot, kSlots, payloadDigest32, nullifier32, shareY)
  const sAlpha = fsAbsorb(tx, "oa.zk.rln.v1.fs.rt0", rootT)
  tx = sAlpha.tx
  const alpha = sAlpha.ch

  // 5. Evaluate Q(x) on 512 LDE points
  const eta = glRootOfUnity(PQ_ZK_STARK_LOG_LDE)
  const omega = glRootOfUnity(PQ_ZK_STARK_LOG_N)
  const pub: AirPublic = {
    depth,
    merkleRoot: root4,
    roomId: room4,
    epochGl,
    slot: BigInt(slot),
    diffSlot: BigInt(diffSlot),
    signalX,
    nullifier: null4,
    shareY,
    w: makeAirW(depth, omega)
  }

  const qEvals = new Array<bigint>(PQ_ZK_STARK_LDE_LEN)
  const tNxt = new Array<bigint>(PQ_ZK_STARK_COLS)
  let xCur = PQ_ZK_GL_GEN
  for (let j = 0; j < PQ_ZK_STARK_LDE_LEN; j++) {
    const nxtJ = (j + PQ_ZK_STARK_BLOWUP) & (PQ_ZK_STARK_LDE_LEN - 1)
    for (let c = 0; c < PQ_ZK_STARK_COLS; c++) {
      tRow[c] = ldeT[c]![j]!
      tNxt[c] = ldeT[c]![nxtJ]!
    }
    qEvals[j] = evalQuotientAt(pub, xCur, tRow, tNxt, alpha)
    xCur = glMul(xCur, eta)
  }

  // Inverse coset NTT for Q(X) -> split into 8 chunks of degree < 64
  pqZkNtt(qEvals, PQ_ZK_STARK_LOG_LDE, true)
  const invG = glInv(PQ_ZK_GL_GEN)
  let invGPow = 1n
  for (let i = 0; i < PQ_ZK_STARK_LDE_LEN; i++) {
    qEvals[i] = glMul(qEvals[i]!, invGPow)
    invGPow = glMul(invGPow, invG)
  }

  const qPolys: Array<Array<bigint>> = []
  const ldeQ: Array<Array<bigint>> = []
  for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) {
    const poly = qEvals.slice(ch * PQ_ZK_STARK_N, (ch + 1) * PQ_ZK_STARK_N)
    qPolys.push(poly)
    const evals = new Array<bigint>(PQ_ZK_STARK_LDE_LEN).fill(0n)
    let gPow = 1n
    for (let i = 0; i < PQ_ZK_STARK_N; i++) {
      evals[i] = glMul(poly[i]!, gPow)
      gPow = glMul(gPow, PQ_ZK_GL_GEN)
    }
    pqZkNtt(evals, PQ_ZK_STARK_LOG_LDE, false)
    ldeQ.push(evals)
  }

  // 6. Commit Quotient Merkle tree
  const qLeaves = new Array<Uint8Array>(PQ_ZK_STARK_LDE_LEN)
  const qRow = new Array<bigint>(PQ_ZK_STARK_Q_CHUNKS)
  for (let j = 0; j < PQ_ZK_STARK_LDE_LEN; j++) {
    for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) qRow[ch] = ldeQ[ch]![j]!
    qLeaves[j] = hashLeafU64(LBL_QUO_LEAF, qRow)
  }
  const merkleQ = buildStarkMerkle(qLeaves)
  const rootQ = merkleQ[1]!

  // 7. Sample z & OOD evaluations
  const sZ = fsSampleZ(tx, rootQ)
  tx = sZ.tx
  const z = sZ.z
  const wz = glMul(z, omega)
  const oodTZ = tracePolys.map((p) => polyEval(p, z))
  const oodTWz = tracePolys.map((p) => polyEval(p, wz))
  const oodQZ = qPolys.map((p) => polyEval(p, z))
  const oodBytes = new Uint8Array(PQ_ZK_PROOF_OOD_BYTES)
  let oodPos = 0
  for (const v of oodTZ) {
    writeU64LeInto(oodBytes, oodPos, v)
    oodPos += 8
  }
  for (const v of oodTWz) {
    writeU64LeInto(oodBytes, oodPos, v)
    oodPos += 8
  }
  for (const v of oodQZ) {
    writeU64LeInto(oodBytes, oodPos, v)
    oodPos += 8
  }
  const sBeta = fsAbsorb(tx, "oa.zk.rln.v1.fs.ood", oodBytes)
  tx = sBeta.tx
  const beta = sBeta.ch

  // 8. DEEP polynomial & 5 FRI folding rounds
  let curLayer = new Array<bigint>(PQ_ZK_STARK_LDE_LEN)
  xCur = PQ_ZK_GL_GEN
  for (let j = 0; j < PQ_ZK_STARK_LDE_LEN; j++) {
    for (let c = 0; c < PQ_ZK_STARK_COLS; c++) tRow[c] = ldeT[c]![j]!
    for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) qRow[ch] = ldeQ[ch]![j]!
    curLayer[j] = evalDeepAt(xCur, tRow, qRow, oodTZ, oodTWz, oodQZ, z, wz, beta)
    xCur = glMul(xCur, eta)
  }

  const friLayers: Array<Array<bigint>> = []
  const friMerkles: Array<Array<Uint8Array>> = []
  const friRoots: Array<Uint8Array> = []
  let curG = PQ_ZK_GL_GEN
  let curEta = eta
  for (let k = 0; k < PQ_ZK_STARK_FRI_ROUNDS; k++) {
    friLayers.push(curLayer)
    const half = curLayer.length >>> 1
    const pairLeaves = new Array<Uint8Array>(half)
    for (let p = 0; p < half; p++) {
      pairLeaves[p] = hashLeafU64(LBL_FRI_LEAF, [curLayer[p]!, curLayer[p + half]!])
    }
    const tree = buildStarkMerkle(pairLeaves)
    friMerkles.push(tree)
    friRoots.push(tree[1]!)
    const sGamma = fsAbsorb(tx, "oa.zk.rln.v1.fs.fri", tree[1]!)
    tx = sGamma.tx
    const gamma = sGamma.ch

    const nextLayer = new Array<bigint>(half)
    let xk = curG
    for (let p = 0; p < half; p++) {
      nextLayer[p] = friFoldPair(curLayer[p]!, curLayer[p + half]!, xk, gamma)
      xk = glMul(xk, curEta)
    }
    curLayer = nextLayer
    curG = glMul(curG, curG)
    curEta = glMul(curEta, curEta)
  }

  // Final low-degree polynomial (degree <= 2, 3 coeffs from 16 evals)
  const finEvals = curLayer.slice(0, 16)
  pqZkNtt(finEvals, 4, true)
  const invGf = glInv(curG)
  let invGfPow = 1n
  const finalBytes = new Uint8Array(PQ_ZK_STARK_FINAL_LEN * 8)
  for (let i = 0; i < PQ_ZK_STARK_FINAL_LEN; i++) {
    writeU64LeInto(finalBytes, i * 8, glMul(finEvals[i]!, invGfPow))
    invGfPow = glMul(invGfPow, invGf)
  }
  tx = fsAbsorb(tx, "oa.zk.rln.v1.fs.fin", finalBytes).tx

  // 9. Sample 16 query indices in [0..511]
  const qSeed = blake3Hash(concatBytes(utf8Encode("oa.zk.rln.v1.fs.qry"), tx), 32)
  const qIdx: Array<number> = []
  for (let q = 0; q < PQ_ZK_STARK_QUERIES; q++) {
    const w16 = qSeed[q * 2]! | (qSeed[q * 2 + 1]! << 8)
    qIdx.push(w16 & (PQ_ZK_STARK_LDE_LEN - 1))
  }

  // 10. Serialize fixed-size 43,040-byte proof
  const out = new Uint8Array(PQ_ZK_PROOF_BYTES)
  out.set(PQ_ZK_PROOF_MAGIC, 0)
  out[4] = PQ_ZK_PROOF_VERSION
  out[5] = depth & 0xff
  out[6] = PQ_ZK_STARK_QUERIES
  out[7] = 0
  let pos = PQ_ZK_PROOF_HDR_BYTES
  out.set(rootT, pos)
  pos += 32
  out.set(rootQ, pos)
  pos += 32
  out.set(oodBytes, pos)
  pos += PQ_ZK_PROOF_OOD_BYTES
  for (let k = 0; k < PQ_ZK_STARK_FRI_ROUNDS; k++) {
    out.set(friRoots[k]!, pos)
    pos += 32
  }
  out.set(finalBytes, pos)
  pos += PQ_ZK_STARK_FINAL_LEN * 8

  for (let q = 0; q < PQ_ZK_STARK_QUERIES; q++) {
    const idx = qIdx[q]!
    let qPos = pos + q * PQ_ZK_PROOF_QUERY_BYTES
    for (let c = 0; c < PQ_ZK_STARK_COLS; c++) {
      writeU64LeInto(out, qPos, ldeT[c]![idx]!)
      qPos += 8
    }
    let node = PQ_ZK_STARK_LDE_LEN + idx
    for (let d = 0; d < PQ_ZK_STARK_LOG_LDE; d++) {
      out.set(merkleT[node ^ 1]!, qPos)
      qPos += 32
      node >>>= 1
    }
    for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) {
      writeU64LeInto(out, qPos, ldeQ[ch]![idx]!)
      qPos += 8
    }
    node = PQ_ZK_STARK_LDE_LEN + idx
    for (let d = 0; d < PQ_ZK_STARK_LOG_LDE; d++) {
      out.set(merkleQ[node ^ 1]!, qPos)
      qPos += 32
      node >>>= 1
    }
    let curLen = PQ_ZK_STARK_LDE_LEN
    for (let k = 0; k < PQ_ZK_STARK_FRI_ROUNDS; k++) {
      const half = curLen >>> 1
      const depthK = PQ_ZK_STARK_LOG_LDE - 1 - k
      const pIdx = idx & (half - 1)
      const layer = friLayers[k]!
      const tree = friMerkles[k]!
      writeU64LeInto(out, qPos, layer[pIdx]!)
      writeU64LeInto(out, qPos + 8, layer[pIdx + half]!)
      qPos += 16
      node = half + pIdx
      for (let d = 0; d < depthK; d++) {
        out.set(tree[node ^ 1]!, qPos)
        qPos += 32
        node >>>= 1
      }
      curLen = half
    }
  }

  return { nullifier32, shareY, proofBytes: out }
}

export const verifyPqZkMembership = (input: {
  readonly merkleRoot32: Uint8Array
  readonly depth: number
  readonly roomId32: Uint8Array
  readonly epoch: bigint | number
  readonly slot: number
  readonly kSlots: number
  readonly payloadDigest32: Uint8Array
  readonly nullifier32: Uint8Array
  readonly shareY: GoldilocksLimbs4
  readonly proofBytes: Uint8Array
}): boolean => {
  const { merkleRoot32, depth, roomId32, slot, kSlots, payloadDigest32, nullifier32, shareY, proofBytes } = input
  const epoch = BigInt(input.epoch)
  if (
    merkleRoot32.length !== 32 ||
    roomId32.length !== 32 ||
    payloadDigest32.length !== 32 ||
    nullifier32.length !== 32 ||
    proofBytes.length !== PQ_ZK_PROOF_BYTES
  ) {
    return false
  }
  if (!Number.isInteger(depth) || depth < PQ_ZK_MIN_DEPTH || depth > PQ_ZK_MAX_DEPTH) return false
  if (!Number.isInteger(kSlots) || kSlots <= 0 || !Number.isInteger(slot) || slot < 0 || slot >= kSlots) {
    return false
  }
  for (let i = 0; i < 4; i++) {
    if (shareY[i]! < 0n || shareY[i]! >= PQ_ZK_GL_P) return false
  }
  if (
    proofBytes[0] !== PQ_ZK_PROOF_MAGIC[0] ||
    proofBytes[1] !== PQ_ZK_PROOF_MAGIC[1] ||
    proofBytes[2] !== PQ_ZK_PROOF_MAGIC[2] ||
    proofBytes[3] !== PQ_ZK_PROOF_MAGIC[3] ||
    proofBytes[4] !== PQ_ZK_PROOF_VERSION ||
    proofBytes[5] !== depth ||
    proofBytes[6] !== PQ_ZK_STARK_QUERIES ||
    proofBytes[7] !== 0
  ) {
    return false
  }

  const root4 = bytes32ToLimbs4Strict(merkleRoot32)
  const null4 = bytes32ToLimbs4Strict(nullifier32)
  if (!root4 || !null4) return false

  const omega = glRootOfUnity(PQ_ZK_STARK_LOG_N)
  const { signalX } = pqZkSignalX(payloadDigest32)
  const pub: AirPublic = {
    depth,
    merkleRoot: root4,
    roomId: bytes32ToLimbs4(roomId32),
    epochGl: glReduce(epoch),
    slot: BigInt(slot),
    diffSlot: BigInt(kSlots - 1 - slot),
    signalX,
    nullifier: null4,
    shareY,
    w: makeAirW(depth, omega)
  }

  const rootT = proofBytes.subarray(8, 40)
  const rootQ = proofBytes.subarray(40, 72)
  const oodBytes = proofBytes.subarray(72, 72 + PQ_ZK_PROOF_OOD_BYTES)
  const oodTZ = new Array<bigint>(PQ_ZK_STARK_COLS)
  const oodTWz = new Array<bigint>(PQ_ZK_STARK_COLS)
  const oodQZ = new Array<bigint>(PQ_ZK_STARK_Q_CHUNKS)
  let off = 0
  for (let c = 0; c < PQ_ZK_STARK_COLS; c++) {
    const v = readU64Le(oodBytes, off)
    if (v >= PQ_ZK_GL_P) return false
    oodTZ[c] = v
    off += 8
  }
  for (let c = 0; c < PQ_ZK_STARK_COLS; c++) {
    const v = readU64Le(oodBytes, off)
    if (v >= PQ_ZK_GL_P) return false
    oodTWz[c] = v
    off += 8
  }
  for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) {
    const v = readU64Le(oodBytes, off)
    if (v >= PQ_ZK_GL_P) return false
    oodQZ[ch] = v
    off += 8
  }
  const finalBytes = proofBytes.subarray(PQ_ZK_PROOF_FIN_OFF, PQ_ZK_PROOF_QRY_OFF)
  const finalPoly = new Array<bigint>(PQ_ZK_STARK_FINAL_LEN)
  for (let i = 0; i < PQ_ZK_STARK_FINAL_LEN; i++) {
    const v = readU64Le(finalBytes, i * 8)
    if (v >= PQ_ZK_GL_P) return false
    finalPoly[i] = v
  }

  // Replay Fiat-Shamir
  let tx = fsInit(depth, merkleRoot32, roomId32, epoch, slot, kSlots, payloadDigest32, nullifier32, shareY)
  const sAlpha = fsAbsorb(tx, "oa.zk.rln.v1.fs.rt0", rootT)
  tx = sAlpha.tx
  const alpha = sAlpha.ch
  const sZ = fsSampleZ(tx, rootQ)
  tx = sZ.tx
  const z = sZ.z
  const wz = glMul(z, omega)
  const sBeta = fsAbsorb(tx, "oa.zk.rln.v1.fs.ood", oodBytes)
  tx = sBeta.tx
  const beta = sBeta.ch

  const friGammas = new Array<bigint>(PQ_ZK_STARK_FRI_ROUNDS)
  for (let k = 0; k < PQ_ZK_STARK_FRI_ROUNDS; k++) {
    const rk = proofBytes.subarray(PQ_ZK_PROOF_FRI_R_OFF + k * 32, PQ_ZK_PROOF_FRI_R_OFF + (k + 1) * 32)
    const sG = fsAbsorb(tx, "oa.zk.rln.v1.fs.fri", rk)
    tx = sG.tx
    friGammas[k] = sG.ch
  }
  tx = fsAbsorb(tx, "oa.zk.rln.v1.fs.fin", finalBytes).tx

  // DEEP-ALI identity at z
  const lhsQ = evalQuotientAt(pub, z, oodTZ, oodTWz, alpha)
  let rhsQ = 0n
  const zN = glPow(z, BigInt(PQ_ZK_STARK_N))
  let zNPow = 1n
  for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) {
    rhsQ = glAdd(rhsQ, glMul(oodQZ[ch]!, zNPow))
    zNPow = glMul(zNPow, zN)
  }
  if (lhsQ !== rhsQ) return false

  // Verify 16 queries
  const qSeed = blake3Hash(concatBytes(utf8Encode("oa.zk.rln.v1.fs.qry"), tx), 32)
  const eta0 = glRootOfUnity(PQ_ZK_STARK_LOG_LDE)
  const tLeaf = new Array<bigint>(PQ_ZK_STARK_COLS)
  const qLeaf = new Array<bigint>(PQ_ZK_STARK_Q_CHUNKS)

  for (let q = 0; q < PQ_ZK_STARK_QUERIES; q++) {
    const idx = (qSeed[q * 2]! | (qSeed[q * 2 + 1]! << 8)) & (PQ_ZK_STARK_LDE_LEN - 1)
    const qOff = PQ_ZK_PROOF_QRY_OFF + q * PQ_ZK_PROOF_QUERY_BYTES

    for (let c = 0; c < PQ_ZK_STARK_COLS; c++) {
      const v = readU64Le(proofBytes, qOff + c * 8)
      if (v >= PQ_ZK_GL_P) return false
      tLeaf[c] = v
    }
    if (!verifyStarkMerkle(hashLeafU64(LBL_TRC_LEAF, tLeaf), idx, proofBytes.subarray(qOff + 880, qOff + 1168), PQ_ZK_STARK_LOG_LDE, rootT)) {
      return false
    }

    for (let ch = 0; ch < PQ_ZK_STARK_Q_CHUNKS; ch++) {
      const v = readU64Le(proofBytes, qOff + 1168 + ch * 8)
      if (v >= PQ_ZK_GL_P) return false
      qLeaf[ch] = v
    }
    if (!verifyStarkMerkle(hashLeafU64(LBL_QUO_LEAF, qLeaf), idx, proofBytes.subarray(qOff + 1232, qOff + 1520), PQ_ZK_STARK_LOG_LDE, rootQ)) {
      return false
    }

    const x0 = glMul(PQ_ZK_GL_GEN, glPow(eta0, BigInt(idx)))
    let expectedVal = evalDeepAt(x0, tLeaf, qLeaf, oodTZ, oodTWz, oodQZ, z, wz, beta)

    let friPos = qOff + 1520
    let curLen = PQ_ZK_STARK_LDE_LEN
    let curIdx = idx
    let curG = PQ_ZK_GL_GEN
    let curEta = eta0
    for (let k = 0; k < PQ_ZK_STARK_FRI_ROUNDS; k++) {
      const half = curLen >>> 1
      const depthK = PQ_ZK_STARK_LOG_LDE - 1 - k
      const pIdx = curIdx & (half - 1)
      const isHi = curIdx >= half
      const yLo = readU64Le(proofBytes, friPos)
      const yHi = readU64Le(proofBytes, friPos + 8)
      if (yLo >= PQ_ZK_GL_P || yHi >= PQ_ZK_GL_P) return false
      const rk = proofBytes.subarray(PQ_ZK_PROOF_FRI_R_OFF + k * 32, PQ_ZK_PROOF_FRI_R_OFF + (k + 1) * 32)
      if (!verifyStarkMerkle(hashLeafU64(LBL_FRI_LEAF, [yLo, yHi]), pIdx, proofBytes.subarray(friPos + 16, friPos + 16 + depthK * 32), depthK, rk)) {
        return false
      }
      if ((isHi ? yHi : yLo) !== expectedVal) return false
      const xPair = glMul(curG, glPow(curEta, BigInt(pIdx)))
      expectedVal = friFoldPair(yLo, yHi, xPair, friGammas[k]!)
      friPos += 16 + depthK * 32
      curLen = half
      curIdx = pIdx
      curG = glMul(curG, curG)
      curEta = glMul(curEta, curEta)
    }

    const xFin = glMul(curG, glPow(curEta, BigInt(curIdx)))
    if (polyEval(finalPoly, xFin) !== expectedVal) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// 8. Bounded Nullifier Admission Policy (Parity with #authority pq_zk_admit_signal)
// ---------------------------------------------------------------------------

export const createPqZkNullifierTable = (capacity: number): PqZkNullifierTable => {
  if (!Number.isInteger(capacity) || capacity <= 0) {
    throw new RangeError(`Nullifier table capacity must be > 0 (got ${capacity})`)
  }
  return { capacity, entries: [] }
}

export const admitPqZkSignal = (input: {
  readonly table: PqZkNullifierTable
  readonly activeMerkleRoot32: Uint8Array
  readonly depth: number
  readonly activeEpoch: bigint | number
  readonly kSlotsPerEpoch: number
  readonly roomId32: Uint8Array
  readonly epoch: bigint | number
  readonly slot: number
  readonly payloadDigest32: Uint8Array
  readonly nullifier32: Uint8Array
  readonly shareY: GoldilocksLimbs4
  readonly proofBytes: Uint8Array
}): PqZkAdmitResult => {
  const {
    table,
    activeMerkleRoot32,
    depth,
    kSlotsPerEpoch,
    roomId32,
    slot,
    payloadDigest32,
    nullifier32,
    shareY,
    proofBytes
  } = input
  const activeEpoch = BigInt(input.activeEpoch)
  const epoch = BigInt(input.epoch)

  if (
    table.entries.length > table.capacity ||
    activeMerkleRoot32.length !== 32 ||
    roomId32.length !== 32 ||
    payloadDigest32.length !== 32 ||
    nullifier32.length !== 32 ||
    !Number.isInteger(depth) ||
    depth < PQ_ZK_MIN_DEPTH ||
    depth > PQ_ZK_MAX_DEPTH ||
    !Number.isInteger(kSlotsPerEpoch) ||
    kSlotsPerEpoch <= 0
  ) {
    return { code: PQ_ZK_DENY_INVALID_PARAMS, slashed: false }
  }
  if (epoch !== activeEpoch) {
    return { code: PQ_ZK_DENY_EPOCH_MISMATCH, slashed: false }
  }
  if (!Number.isInteger(slot) || slot < 0 || slot >= kSlotsPerEpoch) {
    return { code: PQ_ZK_DENY_SLOT_OUT_OF_RANGE, slashed: false }
  }
  if (
    !verifyPqZkMembership({
      merkleRoot32: activeMerkleRoot32,
      depth,
      roomId32,
      epoch,
      slot,
      kSlots: kSlotsPerEpoch,
      payloadDigest32,
      nullifier32,
      shareY,
      proofBytes
    })
  ) {
    return { code: PQ_ZK_DENY_INVALID_PROOF, slashed: false }
  }

  const { signalX } = pqZkSignalX(payloadDigest32)
  for (const entry of table.entries) {
    if (
      entry.epoch === epoch &&
      entry.slot === slot &&
      constantTimeEqual(entry.roomId32, roomId32) &&
      constantTimeEqual(entry.nullifier32, nullifier32)
    ) {
      if (entry.signalX === signalX) {
        return { code: PQ_ZK_DENY_DUPLICATE_SIGNAL, slashed: false }
      }
      const recovered = pqZkStarkRecoverSecretOnDoubleSignal(
        roomId32,
        epoch,
        slot,
        nullifier32,
        entry.signalX,
        entry.shareY,
        signalX,
        shareY
      )
      return recovered
        ? {
            code: PQ_ZK_DENY_DOUBLE_SIGNAL,
            slashed: true,
            slashedSk32: recovered.sk32,
            slashedCommit32: recovered.skCommit32
          }
        : { code: PQ_ZK_DENY_DOUBLE_SIGNAL, slashed: false }
    }
  }

  if (table.entries.length >= table.capacity) {
    return { code: PQ_ZK_DENY_TABLE_FULL, slashed: false }
  }
  table.entries.push({
    roomId32: new Uint8Array(roomId32),
    epoch,
    slot,
    nullifier32: new Uint8Array(nullifier32),
    signalX,
    shareY: [shareY[0], shareY[1], shareY[2], shareY[3]]
  })
  return { code: PQ_ZK_ADMIT_ALLOW, slashed: false }
}
