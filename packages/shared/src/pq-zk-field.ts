/**
 * Goldilocks Prime Field (`p = 2^64 - 2^32 + 1`), Canonical RFC-003 §9.1 BLAKE3 Primitives,
 * Poseidon2-Goldilocks Algebraic Hash (`t = 8`), and Radix-2 NTT for `PQ-RLN` (`pq-zk-membership.ts`).
 *
 * Strictly isomorphic pure ES2022 TypeScript (zero `.wasm`, zero `node:*`, zero `Buffer`)
 * with bit-for-bit parity against `#authority runtime/crypto/pq_zk_membership.coax`.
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

export const PQ_ZK_P2_WIDTH = 8
export const PQ_ZK_P2_FULL_HALF = 4
export const PQ_ZK_P2_PARTIAL = 22
export const PQ_ZK_P2_ROUNDS = 30

export const PQ_ZK_DOM_COMMIT = 0x6f61_7a6b_726c_6e01n
export const PQ_ZK_DOM_NULLIFIER = 0x6f61_7a6b_726c_6e02n
export const PQ_ZK_DOM_SLOPE = 0x6f61_7a6b_726c_6e03n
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

export const COL_IN0 = 0
export const COL_F4 = 32
export const COL_WP0 = 40
export const COL_F27 = 62
export const COL_F28 = 70
export const COL_F29 = 78
export const COL_OUT0 = 86
export const COL_SK0 = 94
export const COL_SKC0 = 98
export const COL_B = 102
export const COL_RB = 103
export const COL_RB2 = 104
export const COL_ACC = 105
export const COL_ACC2 = 106
export const COL_ISM = 107
export const COL_ISR = 108
export const COL_ISDM = 109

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

export const readU64Le = (buf: Uint8Array, offset: number): bigint => {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 8)
  return view.getBigUint64(0, true)
}

export const writeU64LeInto = (buf: Uint8Array, offset: number, value: bigint): void => {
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

export const glBatchInv = (vals: ReadonlyArray<bigint>): Array<bigint> => {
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

export const glPow7 = (x: bigint): bigint => {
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
export const LBL_FRI_NODE = utf8Encode("oa.zk.rln.v1.fri.node")
export const LBL_TRC_LEAF = utf8Encode("oa.zk.rln.v1.trc.leaf")
export const LBL_QUO_LEAF = utf8Encode("oa.zk.rln.v1.quo.leaf")
export const LBL_FRI_LEAF = utf8Encode("oa.zk.rln.v1.fri.leaf")
export const LBL_BLIND = utf8Encode("oa.zk.rln.v1.blind")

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

export const P2_RC_CACHE: Array<Array<bigint>> = (() => {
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

export const p2ExternalLinear = (st: Array<bigint>): void => {
  p2M4(st, 0)
  p2M4(st, 4)
  for (let k = 0; k < 4; k++) {
    const s = glAdd(st[k]!, st[k + 4]!)
    st[k] = glAdd(st[k]!, s)
    st[k + 4] = glAdd(st[k + 4]!, s)
  }
}

export const p2InternalLinear = (st: Array<bigint>): void => {
  let sum = 0n
  for (let i = 0; i < PQ_ZK_P2_WIDTH; i++) sum = glAdd(sum, st[i]!)
  for (let i = 0; i < PQ_ZK_P2_WIDTH; i++) {
    st[i] = glAdd(sum, glMul(PQ_ZK_P2_DIAG[i]!, st[i]!))
  }
}

export const p2StepFull = (st: Array<bigint>, rc8: ReadonlyArray<bigint>): void => {
  for (let i = 0; i < PQ_ZK_P2_WIDTH; i++) {
    st[i] = glPow7(glAdd(st[i]!, rc8[i]!))
  }
  p2ExternalLinear(st)
}

export const p2StepPartial = (st: Array<bigint>, rc0: bigint): void => {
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

export const polyEval = (coeffs: ReadonlyArray<bigint>, x: bigint): bigint => {
  let acc = 0n
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = glAdd((acc * x) % PQ_ZK_GL_P, coeffs[i]!)
  }
  return acc
}
