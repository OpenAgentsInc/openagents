/**
 * OACI v1 / PQ2 / PQ3 Confidential Inference KEM, Policy & Envelope Primitives (`RFC-002`, `RFC-003` §2, §6):
 *   - NIST Round 4 HQC-256 (`hqc.coax` v5.1.0) & Orthogonal Multi-KEM `0x0301`
 *     (`X25519 + ML-KEM-1024 + HQC-256` + optional `HW_PSK` / `OOB_PSK`, `psionic#1214`)
 *   - OACI Crypto-Family Policy Floor (`oaciSuiteFamilyMask`, `oaciDefaultSuiteForTier`, `oaciAdmitCryptoFamily`)
 *   - Coax Bit-Exact `OA3E` (`sealOa3eHwPsk`/`openOa3eHwPsk`) & Single-Frame Request Box
 *     (`sealOaciRequestBox`/`openOaciRequestBox`) for `0x0201`, `0x0202`, and `0x0301`
 *   - Metadata-Blind `OACI PQ3` (`psionic#1215`) Return-Token / SURB Seed Rotation & Paced Stream AEAD.
 *
 * Strictly isomorphic: zero `node:*` imports, zero Node `Buffer`, zero `.wasm`.
 */

import {
  CRYPTO_FAMILY_CLASSICAL_ECC, CRYPTO_FAMILY_CODE_BASED, CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_KNOWN_MASK, CRYPTO_FAMILY_STRUCTURED_LATTICE, CRYPTO_FAMILY_UNSTRUCTURED_LATTICE,
  MULTI_KEM_SUITE_MLKEM1024_FRODO1344, MULTI_KEM_SUITE_MLKEM1024_HQC256, MULTI_KEM_SUITE_NONLATTICE_HQC256_PSK,
  OA3E_AEAD_TAG_BYTES, OA3E_COMMIT_TAG_BYTES, OA3E_FLAGS_KNOWN_MASK, OA3E_FLAG_EPOCH_DERIVED_DEK,
  OA3E_FLAG_HASH_SENDER_SIG, OA3E_FLAG_HW_PSK, OA3E_FLAG_OOB_PSK, OA3E_FLAG_PACED_STREAM,
  OA3E_FLAG_PQ_SENDER_SIG, OA3E_HASH_SIG_SHRINCS, OA3E_HASH_SIG_SLH_DSA, OA3E_HEADER_BYTES,
  OA3E_KID_BYTES, OA3E_MAGIC, OA3E_MAX_CHUNK_SIZE, OA3E_MIN_CHUNK_SIZE, OA3E_OACI_MAX_REQUEST_ID_BYTES,
  OA3E_OACI_NONCE_PREFIX_BYTES, OA3E_OACI_PAD_BUCKET_1024, OA3E_OACI_PAD_BUCKET_256,
  OA3E_OACI_PAD_BUCKET_256K, OA3E_OACI_PAD_BUCKET_MAX, OA3E_OACI_PAD_PREFIX_BYTES, OA3E_P256_PK_BYTES,
  OA3E_P256_SS_BYTES, OA3E_SUITE_MLKEM1024_XCHACHA20, OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_SUITE_ORTHOGONAL_XCP, OA3E_VERSION, OA3E_WRAPPED_DEK_BYTES,
  buildOa3eChunkAad, buildOa3eSignatureTranscript, computeOa3eCommitTag, computeOa3eHeaderHash,
  computeOa3eKeyId, deriveOa3eChunkKey, encodeOa3eHeader, getOa3eSuiteSpec, isValidP256PublicKey,
  multiKemCombine, multiKemTranscriptHash, normalizeOa3eAad, openOa3eChunkAead, p256Ecdh,
  p256GenerateKeyPair, p256PublicFromSecret, requireOa3eProvider, sealOa3eChunkAead,
  type HybridKemKeyPair, type HybridKemRawEncapResult, type HybridSigKeyPair, type Oa3eCryptoProvider,
  type Oa3eHashSenderSignature, type Oa3eHashSigAlg, type Oa3eKemAlgorithm, type Oa3eParsedHeader,
  type Oa3eRecipientWrap, type OpenOa3eResult
} from "./e2ee-v3-core.ts"
import {
  blake3DeriveKey, blake3Hash, blake3Keyed, constantTimeEqual, randomBytes,
  readU16Be, readU32Be, readU64Be, sha3_256, writeU16Be, writeU32Be, writeU64Be,
  xchacha20Poly1305Open, xchacha20Poly1305Seal, zeroizeBytes
} from "./e2ee-v3-primitives.ts"
import { x25519Ecdh, x25519PublicFromSecret } from "./pqc-curve25519.ts"
import {
  mlkemDecapsInternal, mlkemEncaps, mlkemEncapsInternal, mlkemKeygenInternal, type MlKemLevel
} from "./pqc-ml-kem.ts"
import { Sha3Sponge, sha3_512Bytes } from "./pqc-sha3.ts"
import { concatBytes, utf8Encode } from "./sha256.ts"

const MASK64 = 0xffff_ffff_ffff_ffffn

// ---------------------------------------------------------------------------
// NIST Round 4 HQC-256 (`@coax/crypto/hqc.coax` v5.1.0, byte-for-byte parity)
// ---------------------------------------------------------------------------

export const HQC_SEED_BYTES = 32 as const
export const HQC_SALT_BYTES = 16 as const
export const HQC_SS_BYTES = 32 as const
export const HQC256_N = 57_637 as const
export const HQC256_N1 = 90 as const
export const HQC256_N2 = 640 as const
export const HQC256_N1N2 = 57_600 as const
export const HQC256_K = 32 as const
export const HQC256_T = 29 as const
export const HQC256_G = 59 as const
export const HQC256_OMEGA = 132 as const
export const HQC256_OMEGA_E = 150 as const
export const HQC256_OMEGA_R = 150 as const
export const HQC256_VEC_N_BYTES = 7_205 as const
export const HQC256_VEC_N_64 = 901 as const
export const HQC256_VEC_N1N2_BYTES = 7_200 as const
export const HQC256_VEC_N1N2_64 = 900 as const
export const HQC256_EK_BYTES = 7_237 as const
export const HQC256_DK_BYTES = 32 as const
export const HQC256_CT_BYTES = 14_421 as const
export const HQC256_RAND_BYTES = 48 as const

const HQC256_N_MU = 74_517n
const HQC256_REJ_THRESH = 16_772_367
const HQC256_BETA0 = 0xf4
const HQC_GF_ALPHA = 3
const HQC_GF_ALPHA_INV = 246

const HQC256_RS_POLY = new Uint8Array([
  35, 203, 35, 52, 165, 121, 125, 73, 136, 42, 235, 82, 232, 122, 67, 98,
  51, 188, 230, 82, 164, 117, 103, 184, 209, 218, 244, 181, 122, 10, 25, 138,
  216, 182, 225, 145, 100, 244, 5, 142, 213, 238, 15, 150, 59, 28, 244, 222,
  252, 85, 125, 59, 52, 215, 180, 34, 173, 208, 1
])

const hqcXof = (seed: Uint8Array, dom?: number): Sha3Sponge => {
  const sp = Sha3Sponge.shake256().absorb(seed)
  if (dom !== undefined) sp.absorb(new Uint8Array([dom & 0xff]))
  return sp
}

const hqcHashH = (ek: Uint8Array): Uint8Array => sha3_256(concatBytes(ek, new Uint8Array([1])))
const hqcHashI = (seed32: Uint8Array): Uint8Array => sha3_512Bytes(seed32, new Uint8Array([2]))
const hqcHashG = (hEk32: Uint8Array, m: Uint8Array, salt16: Uint8Array): Uint8Array =>
  sha3_512Bytes(hEk32, m, salt16, new Uint8Array([0]))
const hqcHashJ = (hEk32: Uint8Array, sigma: Uint8Array, ct: Uint8Array): Uint8Array =>
  sha3_256(concatBytes(hEk32, sigma, ct, new Uint8Array([3])))

const hqcBytesToU64 = (src: Uint8Array, dst: BigUint64Array, nwords: number): void => {
  dst.fill(0n, 0, nwords)
  const full = src.length >>> 3
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength)
  for (let w = 0; w < full; w++) dst[w] = view.getBigUint64(w * 8, true)
  const rem = src.length - full * 8
  if (rem > 0) {
    let acc = 0n
    for (let r = 0; r < rem; r++) acc |= BigInt(src[full * 8 + r]!) << BigInt(r * 8)
    dst[full] = acc
  }
}

const hqcU64ToBytes = (src: BigUint64Array, dst: Uint8Array, nbytes: number): void => {
  const full = nbytes >>> 3
  const view = new DataView(dst.buffer, dst.byteOffset, dst.byteLength)
  for (let w = 0; w < full; w++) view.setBigUint64(w * 8, src[w]!, true)
  const rem = nbytes - full * 8
  if (rem > 0) {
    const v = src[full]!
    for (let r = 0; r < rem; r++) dst[full * 8 + r] = Number((v >> BigInt(r * 8)) & 0xffn)
  }
}

const hqcGfMul = (aIn: number, bIn: number): number => {
  const a = aIn & 0xff, b = bIn & 0xff, m = 0x49, mc = 0x1249
  const a0 = a & m, b0 = b & m, a1 = (a >>> 1) & m, b1 = (b >>> 1) & m, a2 = (a >>> 2) & m, b2 = (b >>> 2) & m
  const c0 = (Math.imul(a0, b0) ^ ((Math.imul(a1, b2) ^ Math.imul(a2, b1)) << 3)) & mc
  const c1 = ((Math.imul(a0, b1) ^ Math.imul(a1, b0) ^ (Math.imul(a2, b2) << 3)) & mc) << 1
  const c2 = ((Math.imul(a0, b2) ^ Math.imul(a1, b1) ^ Math.imul(a2, b0)) & mc) << 2
  const prod = c0 | c1 | c2
  const h1 = prod >>> 8
  const p1 = (prod & 0xff) ^ h1 ^ (h1 << 1) ^ (h1 << 3) ^ (h1 << 4)
  const h2 = p1 >>> 8
  return ((p1 & 0xff) ^ h2 ^ (h2 << 1) ^ (h2 << 3) ^ (h2 << 4)) & 0xff
}

const hqcGfInv = (a: number): number => {
  const a2 = hqcGfMul(a, a), a3 = hqcGfMul(a2, a), a4 = hqcGfMul(a2, a2)
  const a7 = hqcGfMul(a4, a3), a11 = hqcGfMul(a4, a7), a15 = hqcGfMul(a11, a4)
  const a30 = hqcGfMul(a15, a15), a60 = hqcGfMul(a30, a30), a120 = hqcGfMul(a60, a60)
  return hqcGfMul(hqcGfMul(a120, a7), hqcGfMul(a120, a7))
}

const hqcClmul32 = (a: bigint, b: bigint): bigint => {
  const m = 0x1111_1111n, mc = 0x1111_1111_1111_1111n
  const a0 = a & m, b0 = b & m, a1 = (a >> 1n) & m, b1 = (b >> 1n) & m
  const a2 = (a >> 2n) & m, b2 = (b >> 2n) & m, a3 = (a >> 3n) & m, b3 = (b >> 3n) & m
  const c0 = ((a0 * b0) ^ (((a1 * b3) ^ (a2 * b2) ^ (a3 * b1)) << 4n)) & mc
  const c1 = ((((a0 * b1) ^ (a1 * b0) ^ (((a2 * b3) ^ (a3 * b2)) << 4n)) & mc) << 1n) & MASK64
  const c2 = ((((a0 * b2) ^ (a1 * b1) ^ (a2 * b0) ^ ((a3 * b3) << 4n)) & mc) << 2n) & MASK64
  const c3 = ((((a0 * b3) ^ (a1 * b2) ^ (a2 * b1) ^ (a3 * b0)) & mc) << 3n) & MASK64
  return c0 | c1 | c2 | c3
}

const hqcClmul64 = (a: bigint, b: bigint, out: BigUint64Array, outOff: number): void => {
  const al = a & 0xffff_ffffn, ah = a >> 32n, bl = b & 0xffff_ffffn, bh = b >> 32n
  const z0 = hqcClmul32(al, bl), z2 = hqcClmul32(ah, bh), z1 = hqcClmul32(al ^ ah, bl ^ bh) ^ z0 ^ z2
  out[outOff] = (z0 ^ ((z1 << 32n) & MASK64)) & MASK64
  out[outOff + 1] = (z2 ^ (z1 >> 32n)) & MASK64
}

const hqcKaratsubaMul = (
  r: BigUint64Array, rOff: number, a: BigUint64Array, aOff: number,
  b: BigUint64Array, bOff: number, n: number, tmp: BigUint64Array, tmpOff: number
): void => {
  if (n === 1) {
    hqcClmul64(a[aOff]!, b[bOff]!, r, rOff)
    return
  }
  const n0 = n >> 1, n1 = n - n0
  const z0Off = tmpOff, z2Off = z0Off + 2 * n0, taOff = z2Off + 2 * n1, tbOff = taOff + n1, childOff = tbOff + n1
  hqcKaratsubaMul(tmp, z0Off, a, aOff, b, bOff, n0, tmp, childOff)
  hqcKaratsubaMul(tmp, z2Off, a, aOff + n0, b, bOff + n0, n1, tmp, childOff)
  for (let i = 0; i < n1; i++) {
    tmp[taOff + i] = (i < n0 ? a[aOff + i]! : 0n) ^ a[aOff + n0 + i]!
    tmp[tbOff + i] = (i < n0 ? b[bOff + i]! : 0n) ^ b[bOff + n0 + i]!
  }
  hqcKaratsubaMul(tmp, taOff, tmp, taOff, tmp, tbOff, n1, tmp, childOff)
  for (let i = 0; i < 2 * n; i++) r[rOff + i] = 0n
  for (let i = 0; i < 2 * n0; i++) r[rOff + i] = r[rOff + i]! ^ tmp[z0Off + i]!
  for (let i = 0; i < 2 * n1; i++) r[rOff + 2 * n0 + i] = r[rOff + 2 * n0 + i]! ^ tmp[z2Off + i]!
  for (let i = 0; i < 2 * n1; i++) {
    r[rOff + n0 + i] = r[rOff + n0 + i]! ^ tmp[taOff + i]! ^ (i < 2 * n0 ? tmp[z0Off + i]! : 0n) ^ tmp[z2Off + i]!
  }
}

const hqcVectMul256 = (
  out: BigUint64Array, a1: BigUint64Array, a2: BigUint64Array, unred: BigUint64Array, karat: BigUint64Array
): void => {
  const nw = HQC256_VEC_N_64, sh = BigInt(HQC256_N & 63), invSh = 64n - sh
  hqcKaratsubaMul(unred, 0, a1, 0, a2, 0, nw, karat, 0)
  for (let i = 0; i < nw; i++) {
    out[i] = unred[i]! ^ (unred[i + nw - 1]! >> sh) ^ ((unred[i + nw]! << invSh) & MASK64)
  }
  out[nw - 1] = out[nw - 1]! & ((1n << sh) - 1n)
}

const hqcVectAdd = (out: BigUint64Array, v1: BigUint64Array, v2: BigUint64Array, nwords: number): void => {
  for (let i = 0; i < nwords; i++) out[i] = v1[i]! ^ v2[i]!
}

const hqcBarrettModN256 = (x: number): number => {
  const q = Number((BigInt(x >>> 0) * HQC256_N_MU) >> 32n)
  const r = ((x >>> 0) - Math.imul(q, HQC256_N)) >>> 0
  return r >= HQC256_N ? r - HQC256_N : r
}

const hqcWriteSupport = (v: BigUint64Array, support: Uint32Array, weight: number, nwords: number): void => {
  v.fill(0n, 0, nwords)
  for (let i = 0; i < weight; i++) {
    const pos = support[i]!
    v[pos >>> 6] = v[pos >>> 6]! | (1n << BigInt(pos & 63))
  }
}

const hqcSampleFixedWeight1 = (sp: Sha3Sponge, v: BigUint64Array, weight: number): void => {
  const support = new Uint32Array(weight), rb = new Uint8Array(3)
  let i = 0
  while (i < weight) {
    sp.squeezeInto(rb)
    let cand = rb[0]! | (rb[1]! << 8) | (rb[2]! << 16)
    let accept = cand < HQC256_REJ_THRESH ? 1 : 0
    cand = hqcBarrettModN256(cand)
    for (let j = 0; j < i; j++) if (support[j] === cand) accept = 0
    if (accept === 1) support[i++] = cand
  }
  hqcWriteSupport(v, support, weight, HQC256_VEC_N_64)
  support.fill(0)
  zeroizeBytes(rb)
}

const hqcSampleFixedWeight2 = (sp: Sha3Sponge, v: BigUint64Array, weight: number): void => {
  const support = new Uint32Array(weight), rbytes = new Uint8Array(4 * weight)
  sp.squeezeInto(rbytes)
  const view = new DataView(rbytes.buffer, rbytes.byteOffset, rbytes.byteLength)
  for (let i = 0; i < weight; i++) {
    support[i] = (i + Number((BigInt(view.getUint32(4 * i, true)) * BigInt(HQC256_N - i)) >> 32n)) >>> 0
  }
  for (let i = weight - 2; i >= 0; i--) {
    for (let j = i + 1; j < weight; j++) {
      if (support[j] === support[i]) {
        support[i] = i >>> 0
        break
      }
    }
  }
  hqcWriteSupport(v, support, weight, HQC256_VEC_N_64)
  support.fill(0)
  zeroizeBytes(rbytes)
}

const hqcVectSetRandom256 = (sp: Sha3Sponge, v: BigUint64Array): void => {
  const tmp = new Uint8Array(HQC256_VEC_N_BYTES)
  sp.squeezeInto(tmp)
  hqcBytesToU64(tmp, v, HQC256_VEC_N_64)
  v[HQC256_VEC_N_64 - 1] = v[HQC256_VEC_N_64 - 1]! & ((1n << BigInt(HQC256_N & 63)) - 1n)
  zeroizeBytes(tmp)
}

const hqcBit0Mask32 = (x: number): number => ((x & 1) !== 0 ? 0xffff_ffff : 0) >>> 0

const hqcRmEncode256 = (cdw: BigUint64Array, msg: Uint8Array): void => {
  for (let i = 0; i < HQC256_N1; i++) {
    const m = msg[i]!
    let fw = hqcBit0Mask32(m >>> 7)
    fw = (fw ^ (hqcBit0Mask32(m) & 0x5555_5555)) >>> 0
    fw = (fw ^ (hqcBit0Mask32(m >>> 1) & 0x3333_3333)) >>> 0
    fw = (fw ^ (hqcBit0Mask32(m >>> 2) & 0x0f0f_0f0f)) >>> 0
    fw = (fw ^ (hqcBit0Mask32(m >>> 3) & 0xff00_ff00)) >>> 0
    fw = (fw ^ (hqcBit0Mask32(m >>> 4) & 0xffff_0000)) >>> 0
    const u0 = fw
    fw = (fw ^ hqcBit0Mask32(m >>> 5)) >>> 0
    const u1 = fw
    fw = (fw ^ hqcBit0Mask32(m >>> 6)) >>> 0
    const u3 = fw
    const u2 = (fw ^ hqcBit0Mask32(m >>> 5)) >>> 0
    const w0 = BigInt(u0) | (BigInt(u1) << 32n), w1 = BigInt(u2) | (BigInt(u3) << 32n)
    for (let copy = 0; copy < 5; copy++) {
      cdw[i * 10 + copy * 2] = w0
      cdw[i * 10 + copy * 2 + 1] = w1
    }
  }
}

const hqcRmDecode256 = (msg: Uint8Array, cdw: BigUint64Array): void => {
  const expA = new Int32Array(128), expB = new Int32Array(128)
  for (let idx = 0; idx < HQC256_N1; idx++) {
    expA.fill(0)
    for (let copy = 0; copy < 5; copy++) {
      const w0 = cdw[idx * 10 + copy * 2]!, w1 = cdw[idx * 10 + copy * 2 + 1]!
      const parts = [
        Number(w0 & 0xffff_ffffn) >>> 0, Number((w0 >> 32n) & 0xffff_ffffn) >>> 0,
        Number(w1 & 0xffff_ffffn) >>> 0, Number((w1 >> 32n) & 0xffff_ffffn) >>> 0
      ]
      for (let part = 0; part < 4; part++) {
        const wp = parts[part]!
        for (let bit = 0; bit < 32; bit++) expA[part * 32 + bit] = expA[part * 32 + bit]! + ((wp >>> (bit ^ 7)) & 1)
      }
    }
    for (let pass = 0; pass < 3; pass++) {
      for (let j = 0; j < 64; j++) {
        expB[j] = expA[2 * j]! + expA[2 * j + 1]!
        expB[j + 64] = expA[2 * j]! - expA[2 * j + 1]!
      }
      for (let j = 0; j < 64; j++) {
        expA[j] = expB[2 * j]! + expB[2 * j + 1]!
        expA[j + 64] = expB[2 * j]! - expB[2 * j + 1]!
      }
    }
    for (let j = 0; j < 64; j++) {
      expB[j] = expA[2 * j]! + expA[2 * j + 1]!
      expB[j + 64] = expA[2 * j]! - expA[2 * j + 1]!
    }
    expB[0] = expB[0]! - 320
    let peakAbs = Math.abs(expB[0]!), peakPosBit = expB[0]! > 0 ? 1 : 0, peakPos = 0
    for (let j = 1; j < 128; j++) {
      const v = expB[j]!, absV = Math.abs(v)
      if (absV > peakAbs) {
        peakAbs = absV
        peakPosBit = v > 0 ? 1 : 0
        peakPos = j
      }
    }
    msg[idx] = (peakPos | (peakPosBit << 7)) & 0xff
  }
  expA.fill(0)
  expB.fill(0)
}

const hqcRsEncode256 = (cdw: Uint8Array, msg: Uint8Array): void => {
  const par = HQC256_N1 - HQC256_K
  cdw.fill(0, 0, par)
  for (let i = 0; i < HQC256_K; i++) {
    const gate = msg[HQC256_K - 1 - i]! ^ cdw[par - 1]!
    for (let idx = par - 1; idx >= 1; idx--) cdw[idx] = cdw[idx - 1]! ^ hqcGfMul(gate, HQC256_RS_POLY[idx]!)
    cdw[0] = hqcGfMul(gate, HQC256_RS_POLY[0]!)
  }
  cdw.set(msg.subarray(0, HQC256_K), par)
}

const hqcRsEvalPoly = (poly: Uint8Array, t: number, beta: number): number => {
  let acc = poly[t]!
  for (let step = 1; step <= t; step++) acc = hqcGfMul(acc, beta) ^ poly[t - step]!
  return acc
}

const hqcRsDecode256 = (msg: Uint8Array, cdw: Uint8Array): void => {
  const t = HQC256_T, twoT = 2 * t
  const syn = new Uint8Array(58), sigma = new Uint8Array(30), sigmaMu = new Uint8Array(30)
  const xSigmaRho = new Uint8Array(30), zPoly = new Uint8Array(30), sigmaOdd = new Uint8Array(30)
  const errPos = new Uint8Array(32), num = new Uint8Array(32), den = new Uint8Array(32)
  const invDen = new Uint8Array(32), prefix = new Uint8Array(32)

  let alphaI = HQC_GF_ALPHA
  for (let i = 0; i < twoT; i++) {
    let acc = 0
    for (let step = 0; step < HQC256_N1; step++) acc = hqcGfMul(acc, alphaI) ^ cdw[HQC256_N1 - 1 - step]!
    syn[i] = acc
    alphaI = hqcGfMul(alphaI, HQC_GF_ALPHA)
  }

  sigma[0] = 1
  let degSigma = 0, degSigmaRho = 0, rho = -1, dRho = 0, dMu = syn[0]!
  for (let mu = 0; mu < twoT; mu++) {
    const dNz = dMu !== 0, degSigmaMu = degSigma, dRatio = hqcGfMul(dMu, hqcGfInv(dRho))
    sigmaMu.set(sigma.subarray(0, t + 1))
    const lim = Math.min(mu + 1, t)
    for (let i = 1; i <= lim; i++) sigma[i] = sigma[i]! ^ hqcGfMul(dRatio, xSigmaRho[i]!)
    const degXSigmaRho = mu - rho + degSigmaRho
    if (dNz && degSigmaMu < degXSigmaRho) {
      degSigma = degXSigmaRho
      for (let i = t; i >= 1; i--) xSigmaRho[i] = sigmaMu[i - 1]!
      degSigmaRho = degSigmaMu
      rho = mu
      dRho = dMu
    } else {
      for (let i = t; i >= 1; i--) xSigmaRho[i] = xSigmaRho[i - 1]!
    }
    if (mu + 1 < twoT) {
      dMu = syn[mu + 1]!
      for (let i = 1; i <= lim; i++) dMu ^= hqcGfMul(sigma[i]!, syn[mu + 1 - i]!)
    }
  }

  zPoly[0] = 1
  for (let i = 0; i < t; i++) {
    let zi = syn[i]! ^ sigma[i + 1]!
    for (let j = 0; j < i; j++) zi ^= hqcGfMul(sigma[j + 1]!, syn[i - 1 - j]!)
    zPoly[i + 1] = zi
  }
  for (let oddI = 1; oddI <= t; oddI += 2) sigmaOdd[oddI] = sigma[oddI]!

  let beta = HQC256_BETA0
  for (let i = 0; i < HQC256_K; i++) {
    errPos[i] = hqcRsEvalPoly(sigma, t, beta) === 0 ? 1 : 0
    num[i] = hqcRsEvalPoly(zPoly, t, beta)
    den[i] = hqcRsEvalPoly(sigmaOdd, t, beta)
    beta = hqcGfMul(beta, HQC_GF_ALPHA_INV)
  }

  let acc = 1
  for (let i = 0; i < HQC256_K; i++) {
    prefix[i] = acc
    acc = hqcGfMul(acc, den[i] === 0 ? 1 : den[i]!)
  }
  const invAll = hqcGfInv(acc)
  let suffix = 1
  for (let i = HQC256_K - 1; i >= 0; i--) {
    invDen[i] = hqcGfMul(hqcGfMul(prefix[i]!, suffix), invAll)
    suffix = hqcGfMul(suffix, den[i] === 0 ? 1 : den[i]!)
  }

  const par = HQC256_N1 - HQC256_K
  for (let i = 0; i < HQC256_K; i++) {
    msg[i] = cdw[par + i]! ^ (errPos[i] !== 0 && den[i] !== 0 ? hqcGfMul(num[i]!, invDen[i]!) : 0)
  }
  for (const b of [syn, sigma, sigmaMu, xSigmaRho, zPoly, sigmaOdd, errPos, num, den, invDen, prefix]) {
    zeroizeBytes(b)
  }
}

const hqcCodeEncode256 = (em: BigUint64Array, msg: Uint8Array): void => {
  const rsCdw = new Uint8Array(HQC256_N1)
  hqcRsEncode256(rsCdw, msg)
  hqcRmEncode256(em, rsCdw)
  zeroizeBytes(rsCdw)
}

const hqcCodeDecode256 = (msg: Uint8Array, em: BigUint64Array): void => {
  const rsCdw = new Uint8Array(HQC256_N1)
  hqcRmDecode256(rsCdw, em)
  hqcRsDecode256(msg, rsCdw)
  zeroizeBytes(rsCdw)
}

const hqcPkeKeygen256 = (seedPke32: Uint8Array): { readonly ek: Uint8Array; readonly dkPke: Uint8Array } => {
  const kpSeed = hqcHashI(seedPke32)
  const karat = new BigUint64Array(5424), unred = new BigUint64Array(1802)
  const a = new BigUint64Array(HQC256_VEC_N_64), b = new BigUint64Array(HQC256_VEC_N_64)
  const c = new BigUint64Array(HQC256_VEC_N_64), t = new BigUint64Array(HQC256_VEC_N_64)
  try {
    const spDk = hqcXof(kpSeed.subarray(0, 32))
    try {
      hqcSampleFixedWeight1(spDk, b, HQC256_OMEGA)
      hqcSampleFixedWeight1(spDk, a, HQC256_OMEGA)
    } finally {
      spDk.wipe()
    }
    const spEk = hqcXof(kpSeed.subarray(32, 64))
    try {
      hqcVectSetRandom256(spEk, c)
    } finally {
      spEk.wipe()
    }
    hqcVectMul256(t, b, c, unred, karat)
    hqcVectAdd(t, a, t, HQC256_VEC_N_64)
    const ek = new Uint8Array(HQC256_EK_BYTES)
    ek.set(kpSeed.subarray(32, 64), 0)
    hqcU64ToBytes(t, ek.subarray(32, HQC256_EK_BYTES), HQC256_VEC_N_BYTES)
    return { ek, dkPke: kpSeed.slice(0, 32) }
  } finally {
    zeroizeBytes(kpSeed)
    for (const v of [karat, unred, a, b, c, t]) v.fill(0n)
  }
}

const hqcPkeEncrypt256 = (
  ek: Uint8Array, m32: Uint8Array, theta32: Uint8Array
): { readonly uBytes: Uint8Array; readonly vBytes: Uint8Array } => {
  const karat = new BigUint64Array(5424), unred = new BigUint64Array(1802)
  const a = new BigUint64Array(HQC256_VEC_N_64), b = new BigUint64Array(HQC256_VEC_N_64)
  const c = new BigUint64Array(HQC256_VEC_N_64), d = new BigUint64Array(HQC256_VEC_N_64)
  const t = new BigUint64Array(HQC256_VEC_N_64), u = new BigUint64Array(HQC256_VEC_N_64)
  const v = new BigUint64Array(HQC256_VEC_N1N2_64)
  try {
    const spEk = hqcXof(ek.subarray(0, 32))
    try {
      hqcVectSetRandom256(spEk, a)
    } finally {
      spEk.wipe()
    }
    hqcBytesToU64(ek.subarray(32, HQC256_EK_BYTES), b, HQC256_VEC_N_64)
    const spTh = hqcXof(theta32)
    try {
      hqcSampleFixedWeight2(spTh, c, HQC256_OMEGA_R)
      hqcSampleFixedWeight2(spTh, d, HQC256_OMEGA_E)
      hqcSampleFixedWeight2(spTh, t, HQC256_OMEGA_R)
    } finally {
      spTh.wipe()
    }
    hqcVectMul256(u, c, a, unred, karat)
    hqcVectAdd(u, t, u, HQC256_VEC_N_64)
    hqcCodeEncode256(v, m32)
    hqcVectMul256(t, c, b, unred, karat)
    hqcVectAdd(t, d, t, HQC256_VEC_N_64)
    hqcVectAdd(v, v, t, HQC256_VEC_N1N2_64)
    const uBytes = new Uint8Array(HQC256_VEC_N_BYTES), vBytes = new Uint8Array(HQC256_VEC_N1N2_BYTES)
    hqcU64ToBytes(u, uBytes, HQC256_VEC_N_BYTES)
    hqcU64ToBytes(v, vBytes, HQC256_VEC_N1N2_BYTES)
    return { uBytes, vBytes }
  } finally {
    for (const vec of [karat, unred, a, b, c, d, t, u, v]) vec.fill(0n)
  }
}

export const hqc256KeygenInternal = (seed32: Uint8Array): { readonly ek: Uint8Array; readonly dk: Uint8Array } => {
  if (seed32.length !== HQC_SEED_BYTES) throw new RangeError(`HQC-256 seed must be 32 bytes (got ${seed32.length})`)
  const sp = hqcXof(seed32, HQC256_K), seedPke = new Uint8Array(HQC_SEED_BYTES)
  try {
    sp.squeezeInto(seedPke)
    const { ek, dkPke } = hqcPkeKeygen256(seedPke)
    zeroizeBytes(dkPke)
    return { ek, dk: new Uint8Array(seed32) }
  } finally { sp.wipe(); zeroizeBytes(seedPke) }
}

export const hqc256Keygen = (): { readonly ek: Uint8Array; readonly dk: Uint8Array } => {
  const seed = randomBytes(HQC_SEED_BYTES)
  try { return hqc256KeygenInternal(seed) } finally { zeroizeBytes(seed) }
}

export const hqc256EncapsInternal = (ek: Uint8Array, rand48: Uint8Array): { readonly ciphertext: Uint8Array; readonly sharedSecret: Uint8Array } => {
  if (ek.length !== HQC256_EK_BYTES) throw new RangeError(`HQC-256 ek must be ${HQC256_EK_BYTES} bytes`)
  if (rand48.length !== HQC256_RAND_BYTES) throw new RangeError(`HQC-256 rand must be ${HQC256_RAND_BYTES} bytes`)
  const m = rand48.subarray(0, HQC256_K), salt = rand48.subarray(HQC256_K, HQC256_RAND_BYTES)
  const kTheta = hqcHashG(hqcHashH(ek), m, salt)
  try {
    const { uBytes, vBytes } = hqcPkeEncrypt256(ek, m, kTheta.subarray(32, 64))
    return { ciphertext: concatBytes(uBytes, vBytes, salt), sharedSecret: kTheta.slice(0, HQC_SS_BYTES) }
  } finally { zeroizeBytes(kTheta) }
}

export const hqc256Encaps = (ek: Uint8Array): { readonly ciphertext: Uint8Array; readonly sharedSecret: Uint8Array } => {
  const rand = randomBytes(HQC256_RAND_BYTES)
  try { return hqc256EncapsInternal(ek, rand) } finally { zeroizeBytes(rand) }
}

export const hqc256Decaps = (dk32: Uint8Array, ct: Uint8Array): Uint8Array => {
  if (dk32.length !== HQC256_DK_BYTES) throw new RangeError(`HQC-256 dk must be ${HQC256_DK_BYTES} bytes`)
  if (ct.length !== HQC256_CT_BYTES) throw new RangeError(`HQC-256 ct must be ${HQC256_CT_BYTES} bytes`)
  const sp = hqcXof(dk32, HQC256_K)
  const seedPke = new Uint8Array(HQC_SEED_BYTES), sigma = new Uint8Array(HQC256_K), mPrime = new Uint8Array(HQC256_K)
  const karat = new BigUint64Array(5424), unred = new BigUint64Array(1802)
  const yVec = new BigUint64Array(HQC256_VEC_N_64), uVec = new BigUint64Array(HQC256_VEC_N_64)
  const vVec = new BigUint64Array(HQC256_VEC_N1N2_64), tVec = new BigUint64Array(HQC256_VEC_N_64)
  let dkPke: Uint8Array | undefined, kTheta: Uint8Array | undefined, kBar: Uint8Array | undefined
  try {
    sp.squeezeInto(seedPke)
    sp.squeezeInto(sigma)
    const kp = hqcPkeKeygen256(seedPke)
    dkPke = kp.dkPke
    const saltOff = HQC256_VEC_N_BYTES + HQC256_VEC_N1N2_BYTES
    hqcBytesToU64(ct.subarray(0, HQC256_VEC_N_BYTES), uVec, HQC256_VEC_N_64)
    hqcBytesToU64(ct.subarray(HQC256_VEC_N_BYTES, saltOff), vVec, HQC256_VEC_N1N2_64)
    const spDk = hqcXof(dkPke)
    try {
      hqcSampleFixedWeight1(spDk, yVec, HQC256_OMEGA)
    } finally {
      spDk.wipe()
    }
    hqcVectMul256(tVec, yVec, uVec, unred, karat)
    hqcVectAdd(tVec, vVec, tVec, HQC256_VEC_N1N2_64)
    hqcCodeDecode256(mPrime, tVec)

    const hEk = hqcHashH(kp.ek), salt = ct.subarray(saltOff, HQC256_CT_BYTES)
    kTheta = hqcHashG(hEk, mPrime, salt)
    kBar = hqcHashJ(hEk, sigma, ct)
    const { uBytes, vBytes } = hqcPkeEncrypt256(kp.ek, mPrime, kTheta.subarray(32, 64))
    const mask = constantTimeEqual(ct, concatBytes(uBytes, vBytes, salt)) ? 0xff : 0x00
    const out = new Uint8Array(HQC_SS_BYTES)
    for (let i = 0; i < HQC_SS_BYTES; i++) out[i] = (kTheta[i]! & mask) | (kBar[i]! & (~mask & 0xff))
    return out
  } finally {
    sp.wipe()
    for (const b of [seedPke, sigma, mPrime, dkPke, kTheta, kBar]) zeroizeBytes(b)
    for (const v of [karat, unred, yVec, uVec, vVec, tVec]) v.fill(0n)
  }
}

// ---------------------------------------------------------------------------
// Orthogonal Multi-KEM 0x0102 (`X25519 + ML-KEM-1024 + HQC-256`, `oaci-kem.coax`)
// ---------------------------------------------------------------------------

export const OACI_ORTHO_XMH_PUB_BYTES = 8_837 as const
export const OACI_ORTHO_XMH_SK_BYTES = 128 as const
export const OACI_ORTHO_XMH_CT_BYTES = 16_021 as const
export const OACI_ORTHO_XMH_RAND_BYTES = 112 as const

export interface OaciOrthoXmhKeyPair {
  readonly publicKey: Uint8Array
  readonly secretKey: Uint8Array
}

const X25519_LOW_O4 = new Uint8Array([
  0xe0, 0xeb, 0x7a, 0x7c, 0x3b, 0x41, 0xb8, 0xae, 0x16, 0x56, 0xe3, 0xfa, 0xf1, 0x9f, 0xc4, 0x6a,
  0xda, 0x09, 0x8d, 0xeb, 0x9c, 0x32, 0xb1, 0xfd, 0x86, 0x62, 0x05, 0x16, 0x5f, 0x49, 0xb8, 0x00
])
const X25519_LOW_O8 = new Uint8Array([
  0x5f, 0x9c, 0x95, 0xbc, 0xa3, 0x50, 0x8c, 0x24, 0xb1, 0xd0, 0xb1, 0x55, 0x9c, 0x83, 0xef, 0x5b,
  0x04, 0x44, 0x5c, 0xc4, 0x58, 0x1c, 0x8e, 0x86, 0xd8, 0x22, 0x4e, 0xdd, 0xd0, 0x9f, 0x11, 0x57
])

export const isValidOaciX25519PublicKey = (pk32: Uint8Array): boolean => {
  if (pk32.length !== 32) return false
  const u = new Uint8Array(pk32)
  u[31] = u[31]! & 0x7f
  let allZero = true, isOne = u[0] === 1, tailFf = u[31] === 0x7f
  for (let i = 0; i < 32; i++) if (u[i] !== 0) allZero = false
  for (let i = 1; i < 32; i++) if (u[i] !== 0) isOne = false
  for (let i = 1; i < 31; i++) if (u[i] !== 0xff) tailFf = false
  if (allZero || isOne || (tailFf && (u[0] === 0xec || u[0] === 0xed || u[0] === 0xee))) return false
  return !constantTimeEqual(u, X25519_LOW_O4) && !constantTimeEqual(u, X25519_LOW_O8)
}

export const oaciOrthoXmhKeygen = (seed128?: Uint8Array): OaciOrthoXmhKeyPair => {
  const seed = seed128 ? new Uint8Array(seed128) : randomBytes(OACI_ORTHO_XMH_SK_BYTES)
  if (seed.length !== OACI_ORTHO_XMH_SK_BYTES) throw new RangeError(`OACI ortho XMH seed must be 128 bytes`)
  const xPub = x25519PublicFromSecret(seed.subarray(0, 32))
  const mlkemKp = mlkemKeygenInternal(1024, seed.subarray(32, 96))
  zeroizeBytes(mlkemKp.dk)
  const hqcKp = hqc256KeygenInternal(seed.subarray(96, 128))
  zeroizeBytes(hqcKp.dk)
  return { publicKey: concatBytes(xPub, mlkemKp.ek, hqcKp.ek), secretKey: seed }
}

export const oaciOrthoXmhEncaps = (
  pk8837: Uint8Array,
  options?: { readonly rand112?: Uint8Array | undefined; readonly psk32?: Uint8Array | undefined }
): { readonly capsule: Uint8Array; readonly sharedSecret: Uint8Array } => {
  if (pk8837.length !== OACI_ORTHO_XMH_PUB_BYTES) throw new RangeError(`OACI ortho XMH pk must be 8837 bytes`)
  if (!isValidOaciX25519PublicKey(pk8837.subarray(0, 32))) throw new Error("OACI ortho XMH refuses low-order X25519 pk")
  const rand = options?.rand112 ? new Uint8Array(options.rand112) : randomBytes(OACI_ORTHO_XMH_RAND_BYTES)
  if (rand.length !== OACI_ORTHO_XMH_RAND_BYTES) throw new RangeError("OACI ortho XMH rand112 must be 112 bytes")
  if (options?.psk32 !== undefined && options.psk32.length !== 32) throw new RangeError("OACI ortho XMH psk32 must be 32 bytes")
  let xSs: Uint8Array | undefined, mlkemSs: Uint8Array | undefined, hqcSs: Uint8Array | undefined
  try {
    const xEphPub = x25519PublicFromSecret(rand.subarray(0, 32))
    xSs = x25519Ecdh(rand.subarray(0, 32), pk8837.subarray(0, 32))
    const mlkemEnc = mlkemEncapsInternal(1024, pk8837.subarray(32, 1600), rand.subarray(32, 64))
    mlkemSs = mlkemEnc.sharedSecret
    const hqcEnc = hqc256EncapsInternal(pk8837.subarray(1600, OACI_ORTHO_XMH_PUB_BYTES), rand.subarray(64, 112))
    hqcSs = hqcEnc.sharedSecret
    const capsule = concatBytes(xEphPub, mlkemEnc.ciphertext, hqcEnc.ciphertext)
    const sharedSecret = multiKemCombine({
      suiteId: MULTI_KEM_SUITE_MLKEM1024_HQC256,
      sharedSecrets: [xSs, mlkemSs, hqcSs],
      psk32: options?.psk32,
      transcriptHash32: multiKemTranscriptHash(capsule, pk8837)
    })
    return { capsule, sharedSecret }
  } finally {
    for (const b of [rand, xSs, mlkemSs, hqcSs]) zeroizeBytes(b)
  }
}

export const oaciOrthoXmhDecaps = (
  sk128: Uint8Array, ct16021: Uint8Array, psk32?: Uint8Array
): { readonly publicKey: Uint8Array; readonly sharedSecret: Uint8Array } => {
  if (sk128.length !== OACI_ORTHO_XMH_SK_BYTES) throw new RangeError("OACI ortho XMH sk must be 128 bytes")
  if (ct16021.length !== OACI_ORTHO_XMH_CT_BYTES) throw new RangeError("OACI ortho XMH ct must be 16021 bytes")
  if (psk32 !== undefined && psk32.length !== 32) throw new RangeError("OACI ortho XMH psk32 must be 32 bytes")
  if (!isValidOaciX25519PublicKey(ct16021.subarray(0, 32))) throw new Error("OACI ortho XMH refuses low-order X25519 ct")
  let xSs: Uint8Array | undefined, mlkemSs: Uint8Array | undefined, hqcSs: Uint8Array | undefined, mlkemDk: Uint8Array | undefined
  try {
    const xPub = x25519PublicFromSecret(sk128.subarray(0, 32))
    xSs = x25519Ecdh(sk128.subarray(0, 32), ct16021.subarray(0, 32))
    const mlkemKp = mlkemKeygenInternal(1024, sk128.subarray(32, 96))
    mlkemDk = mlkemKp.dk
    mlkemSs = mlkemDecapsInternal(1024, mlkemDk, ct16021.subarray(32, 1600))
    const hqcKp = hqc256KeygenInternal(sk128.subarray(96, 128))
    zeroizeBytes(hqcKp.dk)
    hqcSs = hqc256Decaps(sk128.subarray(96, 128), ct16021.subarray(1600, OACI_ORTHO_XMH_CT_BYTES))
    const publicKey = concatBytes(xPub, mlkemKp.ek, hqcKp.ek)
    const sharedSecret = multiKemCombine({
      suiteId: MULTI_KEM_SUITE_MLKEM1024_HQC256,
      sharedSecrets: [xSs, mlkemSs, hqcSs],
      psk32,
      transcriptHash32: multiKemTranscriptHash(ct16021, publicKey)
    })
    return { publicKey, sharedSecret }
  } finally {
    for (const b of [xSs, mlkemSs, hqcSs, mlkemDk]) zeroizeBytes(b)
  }
}

// ---------------------------------------------------------------------------
// OACI Crypto-Family Policy Floor (`oaci.coax`, RFC-003 §2, §6.1)
// ---------------------------------------------------------------------------

export interface OaciCryptoPolicy {
  readonly requireOrthogonalPq?: boolean | undefined
  readonly bannedFamilyMask?: number | undefined
  readonly requirePqReceipt?: boolean | undefined
}

export const oaciMkCapsuleLength = (mkSuiteId: number): number => {
  if (mkSuiteId === MULTI_KEM_SUITE_MLKEM1024_FRODO1344) return 23_296
  if (mkSuiteId === MULTI_KEM_SUITE_MLKEM1024_HQC256) return OACI_ORTHO_XMH_CT_BYTES
  if (mkSuiteId === MULTI_KEM_SUITE_NONLATTICE_HQC256_PSK) return 14_453
  return 0
}

export const oaciSuiteFamilyMask = (suiteId: number, mkSuiteId: number, flags: number): number => {
  const hasOob = (flags & OA3E_FLAG_OOB_PSK) !== 0
  let base = 0
  if (suiteId === OA3E_SUITE_MLKEM768_XCHACHA20 || suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20) {
    base = CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_STRUCTURED_LATTICE
  } else if (suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
    if (mkSuiteId === MULTI_KEM_SUITE_MLKEM1024_FRODO1344) {
      base = CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_STRUCTURED_LATTICE | CRYPTO_FAMILY_UNSTRUCTURED_LATTICE
    } else if (mkSuiteId === MULTI_KEM_SUITE_MLKEM1024_HQC256) {
      base = CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_STRUCTURED_LATTICE | CRYPTO_FAMILY_CODE_BASED
    } else if (mkSuiteId === MULTI_KEM_SUITE_NONLATTICE_HQC256_PSK) {
      if (!hasOob) return 0
      base = CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_CODE_BASED | CRYPTO_FAMILY_HASH_SYMMETRIC
    } else {
      return 0
    }
  } else {
    return 0
  }
  return hasOob ? base | CRYPTO_FAMILY_HASH_SYMMETRIC : base
}

export const oaciDefaultSuiteForTier = (atLevelRank: number, policy: OaciCryptoPolicy = {}): number => {
  if (!Number.isInteger(atLevelRank) || atLevelRank < 1 || atLevelRank > 6) return 0
  const banned = (policy.bannedFamilyMask ?? 0) >>> 0
  if ((banned & ~CRYPTO_FAMILY_KNOWN_MASK) !== 0) return 0
  if (policy.requireOrthogonalPq || (banned & CRYPTO_FAMILY_STRUCTURED_LATTICE) !== 0) return OA3E_SUITE_ORTHOGONAL_XCP
  return atLevelRank >= 2 ? OA3E_SUITE_MLKEM1024_XCHACHA20 : OA3E_SUITE_MLKEM768_XCHACHA20
}

export const oaciAdmitCryptoFamily = (
  atLevelRank: number, suiteId: number, mkSuiteId: number, flags: number, policy: OaciCryptoPolicy = {}
): boolean => {
  if (!Number.isInteger(atLevelRank) || atLevelRank < 1 || atLevelRank > 6) return false
  const banned = (policy.bannedFamilyMask ?? 0) >>> 0
  if ((banned & ~CRYPTO_FAMILY_KNOWN_MASK) !== 0) return false
  if (atLevelRank >= 2 && (flags & OA3E_FLAG_HW_PSK) === 0) return false
  const surviving = oaciSuiteFamilyMask(suiteId, mkSuiteId, flags) & ~CRYPTO_FAMILY_CLASSICAL_ECC & ~banned
  if (surviving === 0) return false
  if (policy.requireOrthogonalPq) {
    if (suiteId !== OA3E_SUITE_ORTHOGONAL_XCP) return false
    const cnt = ((surviving >>> 1) & 1) + ((surviving >>> 2) & 1) + ((surviving >>> 3) & 1) + ((surviving >>> 4) & 1)
    if (cnt < 2) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// OACI v1 / PQ2 Hardware-Bound PSK, OOB PSK, Subkey Derivation & Bucket Padding
// ---------------------------------------------------------------------------

export interface OaciDerivedSubkeys {
  readonly kReq: Uint8Array; readonly kResp: Uint8Array
  readonly kCommit: Uint8Array; readonly nRespPrefix: Uint8Array
}

export const zeroizeOaciSubkeys = (subkeys: OaciDerivedSubkeys | undefined | null): void => {
  if (!subkeys) return
  for (const k of [subkeys.kReq, subkeys.kResp, subkeys.kCommit, subkeys.nRespPrefix]) zeroizeBytes(k)
}

export const mixOaciPsk = (oobPsk32: Uint8Array, zHw32: Uint8Array): Uint8Array => {
  if (oobPsk32.length !== 32 || zHw32.length !== 32) throw new RangeError("mixOaciPsk requires 32-byte inputs")
  const ikm = concatBytes(oobPsk32, zHw32)
  try { return blake3DeriveKey("oa.oaci.psk-mix.v1", ikm, 32) } finally { zeroizeBytes(ikm) }
}

export const resolveOaciEffectivePsk = (
  hasHw: boolean, zHw32: Uint8Array | undefined, hasOob: boolean, oobPsk32: Uint8Array | undefined
): Uint8Array | undefined => {
  if (hasHw) {
    if (!zHw32 || zHw32.length !== OA3E_P256_SS_BYTES) throw new Error("OA3E_FLAG_HW_PSK requires 32-byte z_hw")
    if (constantTimeEqual(zHw32, new Uint8Array(32))) throw new Error("OA3E_FLAG_HW_PSK refuses all-zero z_hw")
  }
  if (hasOob && (!oobPsk32 || oobPsk32.length !== 32)) throw new Error("OA3E_FLAG_OOB_PSK requires 32-byte oobPsk32")
  if (hasHw && hasOob) return mixOaciPsk(oobPsk32!, zHw32!)
  if (hasHw) return new Uint8Array(zHw32!)
  if (hasOob) return new Uint8Array(oobPsk32!)
  return undefined
}

export const computeOaciTranscriptHash = (input: {
  readonly headerBytes: Uint8Array
  readonly aad: Uint8Array | string
  readonly recipientPublicKey: Uint8Array
  readonly hwPskPublicKey?: Uint8Array | undefined
  readonly ephemeralX25519Pub: Uint8Array
  readonly mlkemCiphertext: Uint8Array
  readonly ephemeralP256Pub?: Uint8Array | undefined
}): Uint8Array => {
  if (input.headerBytes.length !== OA3E_HEADER_BYTES) throw new RangeError("OA3E header must be 39 bytes")
  const suiteId = readU16Be(input.headerBytes, 5), suite = getOa3eSuiteSpec(suiteId)
  const flags = readU16Be(input.headerBytes, 35)
  if ((flags & ~OA3E_FLAGS_KNOWN_MASK) !== 0) throw new Error(`Unknown OA3E flags: 0x${flags.toString(16)}`)
  const hasHwPsk = (flags & OA3E_FLAG_HW_PSK) !== 0
  const hwPskPk = input.hwPskPublicKey ?? new Uint8Array(0), ephP256Pk = input.ephemeralP256Pub ?? new Uint8Array(0)
  if (hasHwPsk) {
    if (!isValidP256PublicKey(hwPskPk)) throw new Error("Invalid 65-byte P-256 hw_psk_pk")
    if (!isValidP256PublicKey(ephP256Pk)) throw new Error("Invalid 65-byte P-256 eph_p256_pk")
  } else if (hwPskPk.length !== 0 || ephP256Pk.length !== 0) {
    throw new Error("Non-HW-PSK OACI transcript forbids hw_psk_pk or eph_p256_pk")
  }
  const expectedPkBytes = suiteId === OA3E_SUITE_ORTHOGONAL_XCP ? OACI_ORTHO_XMH_PUB_BYTES : suite.kemPublicKeyBytes
  const expectedCtTail = (suiteId === OA3E_SUITE_ORTHOGONAL_XCP ? OACI_ORTHO_XMH_CT_BYTES : suite.kemCapsuleBytes) - 32
  if (input.recipientPublicKey.length !== expectedPkBytes) throw new RangeError(`Invalid rx_oa3e_pk length`)
  if (input.ephemeralX25519Pub.length !== 32) throw new RangeError("Invalid eph_x25519 length")
  if (input.mlkemCiphertext.length !== expectedCtTail) throw new RangeError("Invalid kem_ct_tail length")
  const aadBytes = normalizeOa3eAad(input.aad)
  return sha3_256(concatBytes(
    utf8Encode("openagents.oaci.th.v1"), new Uint8Array([0]), input.headerBytes,
    writeU64Be(aadBytes.length), aadBytes, input.recipientPublicKey, hwPskPk,
    input.ephemeralX25519Pub, input.mlkemCiphertext, ephP256Pk
  ))
}

export const combineOaciMasterSecret = (input: {
  readonly transcriptHash: Uint8Array
  readonly mlkemSharedSecret: Uint8Array
  readonly x25519SharedSecret: Uint8Array
  readonly hwPskSharedSecret?: Uint8Array | undefined
  readonly requireHwPsk: boolean
}): Uint8Array => {
  if (input.transcriptHash.length !== 32) throw new RangeError("transcript_hash must be 32 bytes")
  if (input.mlkemSharedSecret.length !== 32 || input.x25519SharedSecret.length !== 32) {
    throw new RangeError("pq_ss and x_ss must each be 32 bytes")
  }
  const zHw = input.hwPskSharedSecret ?? new Uint8Array(0)
  if (input.requireHwPsk) {
    if (zHw.length !== OA3E_P256_SS_BYTES) throw new Error(`OA3E_FLAG_HW_PSK requires 32-byte z_hw`)
    if (constantTimeEqual(zHw, new Uint8Array(32))) throw new Error("OA3E_FLAG_HW_PSK refuses all-zero z_hw")
  } else if (zHw.length !== 0) {
    throw new Error("Non-HW-PSK OACI combiner forbids non-empty z_hw")
  }
  const msg = concatBytes(utf8Encode("openagents.oaci.comb.v1"), input.mlkemSharedSecret, input.x25519SharedSecret, zHw)
  try {
    return blake3Keyed(input.transcriptHash, msg, 32)
  } finally {
    zeroizeBytes(msg)
  }
}

export const deriveOaciSubkeys = (ssMaster32: Uint8Array): OaciDerivedSubkeys => {
  if (ssMaster32.length !== 32) throw new RangeError("ss_master must be 32 bytes")
  return {
    kReq: blake3DeriveKey("openagents.oaci.req.v1", ssMaster32, 32),
    kResp: blake3DeriveKey("openagents.oaci.resp.v1", ssMaster32, 32),
    kCommit: blake3DeriveKey("openagents.oaci.commit.v1", ssMaster32, 32),
    nRespPrefix: blake3DeriveKey("openagents.oaci.resp-nonce.v1", ssMaster32, OA3E_OACI_NONCE_PREFIX_BYTES)
  }
}

export const deriveOaciSessionKeysOrtho = (th32: Uint8Array, ssCombined32: Uint8Array): OaciDerivedSubkeys => {
  if (th32.length !== 32 || ssCombined32.length !== 32) throw new RangeError("deriveOaciSessionKeysOrtho requires 32B inputs")
  const msg = concatBytes(utf8Encode("openagents.oaci.ortho.v1"), ssCombined32)
  let ssMaster: Uint8Array | undefined
  try {
    ssMaster = blake3Keyed(th32, msg, 32)
    return deriveOaciSubkeys(ssMaster)
  } finally {
    zeroizeBytes(msg)
    zeroizeBytes(ssMaster)
  }
}

export const computeOaciBoxKeyCommit = (kCommit32: Uint8Array, hdr39: Uint8Array, aadSha256_32: Uint8Array): Uint8Array => {
  if (kCommit32.length !== 32 || hdr39.length !== OA3E_HEADER_BYTES || aadSha256_32.length !== 32) {
    throw new RangeError("computeOaciBoxKeyCommit invalid input lengths")
  }
  return blake3Keyed(kCommit32, concatBytes(utf8Encode("openagents.oaci.kc.v1"), hdr39, aadSha256_32), 32)
}

export const isValidOaciPadBucket = (bucket: number): boolean => {
  if (!Number.isInteger(bucket) || bucket <= 0) return false
  if (bucket === OA3E_OACI_PAD_BUCKET_256 || bucket === OA3E_OACI_PAD_BUCKET_1024) return true
  return bucket >= OA3E_OACI_PAD_BUCKET_256K && bucket <= OA3E_OACI_PAD_BUCKET_MAX && (bucket & (bucket - 1)) === 0
}

export const selectOaciBulkPadBucket = (plaintextBytes: number): number => {
  if (!Number.isInteger(plaintextBytes) || plaintextBytes < 0) throw new RangeError(`Invalid length: ${plaintextBytes}`)
  const need = plaintextBytes + OA3E_OACI_PAD_PREFIX_BYTES
  let bucket: number = OA3E_OACI_PAD_BUCKET_256K
  while (bucket < need && bucket < OA3E_OACI_PAD_BUCKET_MAX) bucket *= 2
  if (bucket > OA3E_OACI_PAD_BUCKET_MAX) throw new RangeError("Payload exceeds max OACI bulk bucket")
  return bucket
}

export const computeOaciPaddedLength = (realLen: number, bucket: number): number => {
  if (!Number.isInteger(realLen) || realLen < 0) throw new RangeError(`Invalid OACI plaintext length: ${realLen}`)
  if (!isValidOaciPadBucket(bucket)) throw new RangeError(`Invalid OACI pad_bucket_bytes: ${bucket}`)
  return Math.ceil((realLen + OA3E_OACI_PAD_PREFIX_BYTES) / bucket) * bucket
}

export const padOaciChunk = (plaintext: Uint8Array, bucket: number = OA3E_OACI_PAD_BUCKET_256): Uint8Array => {
  const out = new Uint8Array(computeOaciPaddedLength(plaintext.length, bucket))
  out.set(writeU32Be(plaintext.length), 0)
  out.set(plaintext, OA3E_OACI_PAD_PREFIX_BYTES)
  return out
}

export const unpadOaciChunk = (padded: Uint8Array, bucket: number = OA3E_OACI_PAD_BUCKET_256): Uint8Array => {
  if (!isValidOaciPadBucket(bucket)) throw new RangeError(`Invalid OACI pad_bucket_bytes: ${bucket}`)
  if (padded.length < bucket || padded.length % bucket !== 0) {
    throw new Error(`OACI padded chunk length ${padded.length} is not a positive multiple of bucket ${bucket}`)
  }
  const realLen = readU32Be(padded, 0)
  if (realLen + OA3E_OACI_PAD_PREFIX_BYTES > padded.length) throw new Error(`OACI real_len=${realLen} exceeds chunk`)
  if (computeOaciPaddedLength(realLen, bucket) !== padded.length) {
    throw new Error(`OACI padded chunk length ${padded.length} is non-canonical for real_len=${realLen}`)
  }
  let padOr = 0
  for (let i = OA3E_OACI_PAD_PREFIX_BYTES + realLen; i < padded.length; i++) padOr |= padded[i]!
  if (padOr !== 0) throw new Error("OACI padded chunk contains non-zero padding bytes")
  return padded.slice(OA3E_OACI_PAD_PREFIX_BYTES, OA3E_OACI_PAD_PREFIX_BYTES + realLen)
}

export const buildOaciResponseChunkAad = (
  requestId: string | Uint8Array, chunkIndex: bigint | number, isFinal: boolean | number
): Uint8Array => {
  const ridBytes = typeof requestId === "string" ? utf8Encode(requestId) : requestId
  if (ridBytes.length === 0 || ridBytes.length > OA3E_OACI_MAX_REQUEST_ID_BYTES) {
    throw new RangeError(`OACI request_id must be 1..${OA3E_OACI_MAX_REQUEST_ID_BYTES} UTF-8 bytes`)
  }
  return concatBytes(utf8Encode("OACI_RESP_V1"), ridBytes, writeU64Be(chunkIndex), new Uint8Array([isFinal ? 1 : 0]))
}

export const buildOaciResponseChunkNonce = (nRespPrefix16: Uint8Array, chunkIndex: bigint | number): Uint8Array => {
  if (nRespPrefix16.length !== OA3E_OACI_NONCE_PREFIX_BYTES) throw new RangeError("OACI N_resp_prefix must be 16 bytes")
  return concatBytes(nRespPrefix16, writeU64Be(chunkIndex))
}

export const sealOaciResponseChunk = (input: {
  readonly kResp32: Uint8Array
  readonly nRespPrefix16: Uint8Array
  readonly requestId: string | Uint8Array
  readonly chunkIndex: bigint | number
  readonly isFinal: boolean | number
  readonly paddedPlaintext: Uint8Array
}): { readonly nonce: Uint8Array; readonly ciphertextWithTag: Uint8Array; readonly frame: Uint8Array } => {
  if (input.kResp32.length !== 32) throw new RangeError("OACI K_resp must be 32 bytes")
  const nonce = buildOaciResponseChunkNonce(input.nRespPrefix16, input.chunkIndex)
  const aad = buildOaciResponseChunkAad(input.requestId, input.chunkIndex, input.isFinal)
  const ciphertextWithTag = xchacha20Poly1305Seal(input.kResp32, nonce, aad, input.paddedPlaintext)
  return { nonce, ciphertextWithTag, frame: concatBytes(nonce, ciphertextWithTag) }
}

export const openOaciResponseChunk = (input: {
  readonly kResp32: Uint8Array
  readonly nRespPrefix16: Uint8Array
  readonly requestId: string | Uint8Array
  readonly chunkIndex: bigint | number
  readonly isFinal: boolean | number
  readonly ciphertextWithTag?: Uint8Array | undefined
  readonly frame?: Uint8Array | undefined
}): Uint8Array => {
  if (input.kResp32.length !== 32) throw new RangeError("OACI K_resp must be 32 bytes")
  const expectedNonce = buildOaciResponseChunkNonce(input.nRespPrefix16, input.chunkIndex)
  const aad = buildOaciResponseChunkAad(input.requestId, input.chunkIndex, input.isFinal)
  let ctWithTag: Uint8Array
  if (input.frame !== undefined) {
    if (input.frame.length < 24 + OA3E_AEAD_TAG_BYTES) throw new Error("OACI response frame truncated")
    if (!constantTimeEqual(input.frame.subarray(0, 24), expectedNonce)) throw new Error("OACI response frame nonce mismatch")
    ctWithTag = input.frame.subarray(24)
  } else if (input.ciphertextWithTag !== undefined) {
    ctWithTag = input.ciphertextWithTag
  } else {
    throw new Error("openOaciResponseChunk requires either frame or ciphertextWithTag")
  }
  return xchacha20Poly1305Open(input.kResp32, expectedNonce, aad, ctWithTag)
}

// ---------------------------------------------------------------------------
// Full OA3E + OACI HW-PSK / OOB-PSK / Ortho 0x0301 Seal & Open
// ---------------------------------------------------------------------------

const CANONICAL_HASH_SIG_CANDIDATES: ReadonlyArray<readonly [Oa3eHashSigAlg, number]> = [
  [OA3E_HASH_SIG_SHRINCS, 659],
  [OA3E_HASH_SIG_SHRINCS, 4321],
  [OA3E_HASH_SIG_SLH_DSA, 7856],
  [OA3E_HASH_SIG_SLH_DSA, 17088],
  [OA3E_HASH_SIG_SLH_DSA, 29792]
]

export const isCanonicalHashSigSize = (alg: Oa3eHashSigAlg, len: number): boolean =>
  CANONICAL_HASH_SIG_CANDIDATES.some(([a, l]) => a === alg && l === len)

export const parseTrailingHashSenderSig = (
  envelope: Uint8Array, minOffset: number
): { readonly trailerStart: number; readonly hashSig: Oa3eHashSenderSignature } => {
  for (const [alg, sigLen] of CANONICAL_HASH_SIG_CANDIDATES) {
    const trailerStart = envelope.length - 3 - sigLen
    if (trailerStart < minOffset) continue
    if (envelope[trailerStart] === alg && readU16Be(envelope, trailerStart + 1) === sigLen) {
      return { trailerStart, hashSig: { hashSigAlg: alg, signature: envelope.slice(trailerStart + 3, envelope.length) } }
    }
  }
  throw new Error("OA3E envelope malformed or unsupported hash sender signature trailer")
}

export const inspectOaciOa3eHeader = (envelope: Uint8Array): Oa3eParsedHeader => {
  if (envelope.length < OA3E_HEADER_BYTES + OA3E_COMMIT_TAG_BYTES + OA3E_AEAD_TAG_BYTES) {
    throw new Error("OA3E envelope truncated: shorter than minimum header + commit + tag")
  }
  for (let i = 0; i < 4; i++) if (envelope[i] !== OA3E_MAGIC[i]) throw new Error("Invalid OA3E magic header")
  if (envelope[4] !== OA3E_VERSION) throw new Error(`Unsupported OA3E version: ${envelope[4]}`)
  const suite = getOa3eSuiteSpec(readU16Be(envelope, 5))
  if (
    suite.suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
    suite.suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20 &&
    suite.suiteId !== OA3E_SUITE_ORTHOGONAL_XCP
  ) {
    throw new Error(`OACI OA3E requires suite 0x0201, 0x0202, or 0x0301`)
  }
  const epochId = readU64Be(envelope, 7), objectId = envelope.slice(15, 31), chunkSize = readU32Be(envelope, 31)
  if (chunkSize < OA3E_MIN_CHUNK_SIZE || chunkSize > OA3E_MAX_CHUNK_SIZE) throw new Error(`Invalid OA3E chunk_size`)
  const flags = readU16Be(envelope, 35)
  if ((flags & ~OA3E_FLAGS_KNOWN_MASK) !== 0) throw new Error(`Unknown OA3E flags bit set: 0x${flags.toString(16)}`)
  const hasSenderSignature = (flags & OA3E_FLAG_PQ_SENDER_SIG) !== 0
  const hasHashSenderSignature = (flags & OA3E_FLAG_HASH_SENDER_SIG) !== 0
  const isEpochDerivedDek = (flags & OA3E_FLAG_EPOCH_DERIVED_DEK) !== 0
  const hasHwPsk = (flags & OA3E_FLAG_HW_PSK) !== 0
  const hasOobPsk = (flags & OA3E_FLAG_OOB_PSK) !== 0
  const hasPacedStream = (flags & OA3E_FLAG_PACED_STREAM) !== 0
  const recipientCount = readU16Be(envelope, 37)
  if (isEpochDerivedDek) throw new Error("OACI OA3E forbids epoch_derived_dek")
  if (hasOobPsk && suite.suiteId === OA3E_SUITE_MLKEM768_XCHACHA20) {
    throw new Error("OACI OA3E forbids OA3E_FLAG_OOB_PSK on Tier 1 suite 0x0201")
  }
  if (recipientCount !== 1) throw new Error(`OACI OA3E requires n_recipients=1 (got ${recipientCount})`)

  const headerBytes = envelope.slice(0, OA3E_HEADER_BYTES), recipients: Array<Oa3eRecipientWrap> = []
  let pos = OA3E_HEADER_BYTES
  if (suite.suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
    if (pos + OA3E_KID_BYTES + 6 > envelope.length) throw new Error("OA3E 0x0301 envelope truncated in recipient header")
    const recipientKid = envelope.slice(pos, pos + OA3E_KID_BYTES)
    pos += OA3E_KID_BYTES
    const mkSuiteId = readU16Be(envelope, pos)
    const capsuleLen = readU32Be(envelope, pos + 2)
    pos += 6
    if (mkSuiteId !== MULTI_KEM_SUITE_MLKEM1024_HQC256) throw new Error(`Unsupported OACI 0x0301 mkSuiteId`)
    if (capsuleLen !== OACI_ORTHO_XMH_CT_BYTES) throw new Error(`Invalid OACI 0x0301 capsule length: ${capsuleLen}`)
    const tailBytes = hasHwPsk ? OA3E_P256_PK_BYTES : OA3E_WRAPPED_DEK_BYTES
    if (pos + capsuleLen + tailBytes > envelope.length) throw new Error("OA3E 0x0301 envelope truncated in capsule")
    const kemCapsule = envelope.slice(pos, pos + capsuleLen)
    pos += capsuleLen
    if (!isValidOaciX25519PublicKey(kemCapsule.subarray(0, 32))) throw new Error("OA3E 0x0301 low-order X25519 key")
    if (hasHwPsk) {
      const ephP256Pk = envelope.slice(pos, pos + OA3E_P256_PK_BYTES)
      pos += OA3E_P256_PK_BYTES
      if (!isValidP256PublicKey(ephP256Pk)) throw new Error("Invalid ephemeral P-256 public key")
      recipients.push({ recipientKid, mkSuiteId, kemCapsule, wrappedDek: new Uint8Array(0), ephP256Pk })
    } else {
      const wrappedDek = envelope.slice(pos, pos + OA3E_WRAPPED_DEK_BYTES)
      pos += OA3E_WRAPPED_DEK_BYTES
      recipients.push({ recipientKid, mkSuiteId, kemCapsule, wrappedDek })
    }
  } else {
    const tailBytes = hasHwPsk ? OA3E_P256_PK_BYTES : OA3E_WRAPPED_DEK_BYTES
    const entrySize = OA3E_KID_BYTES + suite.kemCapsuleBytes + tailBytes
    if (OA3E_HEADER_BYTES + entrySize + OA3E_COMMIT_TAG_BYTES + OA3E_AEAD_TAG_BYTES > envelope.length) {
      throw new Error("OA3E envelope truncated in recipient wraps or commitment tag")
    }
    const recipientKid = envelope.slice(pos, pos + OA3E_KID_BYTES)
    const kemCapsule = envelope.slice(pos + OA3E_KID_BYTES, pos + OA3E_KID_BYTES + suite.kemCapsuleBytes)
    pos += OA3E_KID_BYTES + suite.kemCapsuleBytes
    if (!isValidOaciX25519PublicKey(kemCapsule.subarray(0, 32))) throw new Error("OA3E low-order X25519 key")
    if (hasHwPsk) {
      const ephP256Pk = envelope.slice(pos, pos + OA3E_P256_PK_BYTES)
      pos += OA3E_P256_PK_BYTES
      if (!isValidP256PublicKey(ephP256Pk)) throw new Error("Invalid ephemeral P-256 public key")
      recipients.push({ recipientKid, kemCapsule, wrappedDek: new Uint8Array(0), ephP256Pk })
    } else {
      const wrappedDek = envelope.slice(pos, pos + OA3E_WRAPPED_DEK_BYTES)
      pos += OA3E_WRAPPED_DEK_BYTES
      recipients.push({ recipientKid, kemCapsule, wrappedDek })
    }
  }

  const streamOffset = pos + OA3E_COMMIT_TAG_BYTES
  if (envelope.length < streamOffset + OA3E_AEAD_TAG_BYTES + (hasSenderSignature ? suite.sigTrailerBytes : 0)) {
    throw new Error("OA3E envelope truncated in recipient wraps or commitment tag")
  }
  const recipientsBytes = envelope.slice(OA3E_HEADER_BYTES, pos)
  return {
    version: OA3E_VERSION, suiteId: suite.suiteId, suite, epochId, objectId, chunkSize, flags,
    hasSenderSignature, hasHashSenderSignature, isEpochDerivedDek, hasHwPsk, hasOobPsk, hasPacedStream,
    recipientCount, recipients, headerBytes, recipientsBytes,
    headerHash: computeOa3eHeaderHash(headerBytes, recipientsBytes),
    commitTag: envelope.slice(pos, streamOffset), streamOffset
  }
}

export const pureTsKemEncapsRaw = (
  algorithm: Oa3eKemAlgorithm, recipientPublicKey: Uint8Array, ephemeralSeed64?: Uint8Array
): HybridKemRawEncapResult => {
  const level: MlKemLevel = algorithm === "x25519-ml-kem-1024" ? 1024 : 768
  const expectedPub = level === 1024 ? 1600 : 1216
  if (recipientPublicKey.length !== expectedPub) throw new RangeError(`Invalid ${algorithm} pk length`)
  if (!isValidOaciX25519PublicKey(recipientPublicKey.subarray(0, 32))) throw new Error("Low-order recipient X25519 key")
  if (ephemeralSeed64 !== undefined && ephemeralSeed64.length !== 64) throw new RangeError("ephemeralSeed64 must be 64B")
  const xEphSk = ephemeralSeed64 ? ephemeralSeed64.slice(0, 32) : randomBytes(32)
  try {
    const xEphPub = x25519PublicFromSecret(xEphSk)
    const xSs = x25519Ecdh(xEphSk, recipientPublicKey.subarray(0, 32))
    const pqEnc = ephemeralSeed64
      ? mlkemEncapsInternal(level, recipientPublicKey.subarray(32), ephemeralSeed64.subarray(32, 64))
      : mlkemEncaps(level, recipientPublicKey.subarray(32))
    return { capsule: concatBytes(xEphPub, pqEnc.ciphertext), x25519SharedSecret: xSs, mlkemSharedSecret: pqEnc.sharedSecret }
  } finally {
    zeroizeBytes(xEphSk)
  }
}

export const decodeRawOrProviderKemSk = (
  algorithm: Oa3eKemAlgorithm, recipientKeyPair?: HybridKemKeyPair, recipientSecretKeyRaw?: Uint8Array
): { readonly xSk: Uint8Array; readonly pqDk: Uint8Array; readonly rxPub: Uint8Array } => {
  const level: MlKemLevel = algorithm === "x25519-ml-kem-1024" ? 1024 : 768
  const expectedDk = level === 1024 ? 3168 : 2400, ekOffset = level === 1024 ? 1536 : 1152, ekLen = level === 1024 ? 1568 : 1184
  if (recipientSecretKeyRaw !== undefined) {
    if (recipientSecretKeyRaw.length !== 32 + expectedDk) throw new RangeError(`Invalid raw ${algorithm} sk length`)
    const xSk = recipientSecretKeyRaw.subarray(0, 32), pqDk = recipientSecretKeyRaw.subarray(32)
    return { xSk, pqDk, rxPub: concatBytes(x25519PublicFromSecret(xSk), pqDk.subarray(ekOffset, ekOffset + ekLen)) }
  }
  if (!recipientKeyPair) throw new Error("OA3E HW-PSK open requires recipientKeyPair or recipientSecretKeyRaw")
  if (recipientKeyPair.algorithm !== algorithm) throw new Error(`Recipient KEM algorithm mismatch`)
  const encoded = recipientKeyPair.secretKey
  if (encoded.length < 8) throw new Error("Malformed recipient hybrid secret key encoding")
  const lenA = readU32Be(encoded, 0), startB = 4 + lenA
  if (startB + 4 > encoded.length) throw new Error("Malformed recipient hybrid secret key encoding")
  const lenB = readU32Be(encoded, startB)
  if (startB + 4 + lenB !== encoded.length || lenA !== 32 || lenB !== expectedDk) {
    throw new Error("Malformed recipient hybrid secret key encoding")
  }
  return { xSk: encoded.subarray(4, 4 + lenA), pqDk: encoded.subarray(startB + 4, startB + 4 + lenB), rxPub: recipientKeyPair.publicKey }
}

export interface SealOa3eHwPskOptions {
  readonly suiteId?: typeof OA3E_SUITE_MLKEM768_XCHACHA20 | typeof OA3E_SUITE_MLKEM1024_XCHACHA20 | typeof OA3E_SUITE_ORTHOGONAL_XCP | undefined
  readonly epochId?: bigint | number | undefined
  readonly objectId?: Uint8Array | undefined
  readonly chunkSize?: number | undefined
  readonly aad?: Uint8Array | string | undefined
  readonly recipientPublicKey: Uint8Array
  readonly hwPskPublicKey?: Uint8Array | undefined
  readonly useHwPsk?: boolean | undefined
  readonly oobPsk32?: Uint8Array | undefined
  readonly pacedStream?: boolean | undefined
  readonly ephemeralKemSeed64?: Uint8Array | undefined
  readonly ephemeralOrthoRand112?: Uint8Array | undefined
  readonly ephemeralP256SecretKey?: Uint8Array | undefined
  readonly senderSigKeyPair?: HybridSigKeyPair | undefined
  readonly signHashSender?: ((sigDigest32: Uint8Array) => Oa3eHashSenderSignature) | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface SealOa3eHwPskResult {
  readonly envelope: Uint8Array; readonly headerBytes: Uint8Array; readonly headerHash: Uint8Array
  readonly commitTag: Uint8Array; readonly recipientEntry: Uint8Array; readonly transcriptHash: Uint8Array
  readonly subkeys: OaciDerivedSubkeys; readonly ephemeralP256PublicKey: Uint8Array | null
}

export interface OpenOa3eHwPskOptions {
  readonly aad?: Uint8Array | string | undefined; readonly recipientKeyPair?: HybridKemKeyPair | undefined
  readonly recipientSecretKeyRaw?: Uint8Array | undefined; readonly hwPskPublicKey?: Uint8Array | undefined
  readonly hwPskSharedSecret?: Uint8Array | undefined; readonly hwPskSecretKey?: Uint8Array | undefined
  readonly oobPsk32?: Uint8Array | undefined; readonly senderSigPublicKey?: Uint8Array | undefined
  readonly requireSenderSignature?: boolean | undefined
  readonly verifyHashSender?: ((sigDigest32: Uint8Array, sig: Oa3eHashSenderSignature) => boolean) | undefined
  readonly requireHashSenderSignature?: boolean | undefined; readonly provider?: Oa3eCryptoProvider | undefined
}

export interface OpenOa3eHwPskResult extends OpenOa3eResult {
  readonly transcriptHash: Uint8Array; readonly subkeys: OaciDerivedSubkeys
}

export const sealOa3eHwPsk = (plaintext: Uint8Array, options: SealOa3eHwPskOptions): SealOa3eHwPskResult => {
  const suiteId = options.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  if (
    suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
    suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20 &&
    suiteId !== OA3E_SUITE_ORTHOGONAL_XCP
  ) {
    throw new Error(`OACI OA3E requires suite 0x0201, 0x0202, or 0x0301`)
  }
  const suite = getOa3eSuiteSpec(suiteId), useHwPsk = options.useHwPsk !== false, hasOobPsk = options.oobPsk32 !== undefined
  if (hasOobPsk) {
    if (suiteId === OA3E_SUITE_MLKEM768_XCHACHA20) throw new Error("OA3E_FLAG_OOB_PSK is forbidden on suite 0x0201")
    if (options.oobPsk32!.length !== 32) throw new RangeError("OA3E oobPsk32 must be 32 bytes")
  }
  const epochId = BigInt(options.epochId ?? 1), objectId = options.objectId ? new Uint8Array(options.objectId) : randomBytes(16)
  if (objectId.length !== 16) throw new RangeError("OA3E objectId must be 16 bytes")
  const chunkSize = options.chunkSize ?? OA3E_MIN_CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize < OA3E_MIN_CHUNK_SIZE || chunkSize > OA3E_MAX_CHUNK_SIZE) {
    throw new RangeError(`OA3E chunkSize out of range`)
  }
  const expectedPkBytes = suiteId === OA3E_SUITE_ORTHOGONAL_XCP ? OACI_ORTHO_XMH_PUB_BYTES : suite.kemPublicKeyBytes
  if (options.recipientPublicKey.length !== expectedPkBytes) throw new RangeError(`Invalid recipient KEM pk length`)
  const hasSig = options.senderSigKeyPair !== undefined, hasHashSig = options.signHashSender !== undefined
  if (hasSig && options.senderSigKeyPair!.algorithm !== suite.sig) throw new Error("Sender signature algorithm mismatch")

  let ephP256Pk: Uint8Array | null = null, zHw: Uint8Array | undefined
  if (useHwPsk) {
    if (!options.hwPskPublicKey || !isValidP256PublicKey(options.hwPskPublicKey)) {
      throw new Error("OA3E_FLAG_HW_PSK requires a valid 65-byte P-256 hwPskPublicKey")
    }
    if (options.ephemeralP256SecretKey !== undefined) {
      ephP256Pk = p256PublicFromSecret(options.ephemeralP256SecretKey)
      zHw = p256Ecdh(options.ephemeralP256SecretKey, options.hwPskPublicKey)
    } else {
      const ephKp = p256GenerateKeyPair()
      try {
        ephP256Pk = ephKp.publicKey
        zHw = p256Ecdh(ephKp.secretKey, options.hwPskPublicKey)
      } finally {
        zeroizeBytes(ephKp.secretKey)
      }
    }
  } else if (options.hwPskPublicKey !== undefined && options.hwPskPublicKey.length > 0) {
    throw new Error("useHwPsk=false forbids supplying hwPskPublicKey")
  }

  const flags =
    (hasSig ? OA3E_FLAG_PQ_SENDER_SIG : 0) |
    (useHwPsk ? OA3E_FLAG_HW_PSK : 0) |
    (hasHashSig ? OA3E_FLAG_HASH_SENDER_SIG : 0) |
    (hasOobPsk ? OA3E_FLAG_OOB_PSK : 0) |
    (options.pacedStream ? OA3E_FLAG_PACED_STREAM : 0)
  const headerBytes = encodeOa3eHeader({ suiteId, epochId, objectId, chunkSize, flags, recipientCount: 1 })
  const aadBytes = normalizeOa3eAad(options.aad), kid = computeOa3eKeyId(options.recipientPublicKey)
  let pskEff: Uint8Array | undefined, ssMaster: Uint8Array | undefined
  let xSs: Uint8Array | undefined, pqSs: Uint8Array | undefined, ssComb: Uint8Array | undefined
  try {
    pskEff = resolveOaciEffectivePsk(useHwPsk, zHw, hasOobPsk, options.oobPsk32)
    let capsule: Uint8Array, recipientEntry: Uint8Array, transcriptHash: Uint8Array, subkeys: OaciDerivedSubkeys

    if (suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
      const orthoEnc = oaciOrthoXmhEncaps(options.recipientPublicKey, { rand112: options.ephemeralOrthoRand112, psk32: pskEff })
      capsule = orthoEnc.capsule
      ssComb = orthoEnc.sharedSecret
      const tail = useHwPsk ? ephP256Pk! : new Uint8Array(OA3E_WRAPPED_DEK_BYTES)
      recipientEntry = concatBytes(kid, writeU16Be(MULTI_KEM_SUITE_MLKEM1024_HQC256), writeU32Be(capsule.length), capsule, tail)
      transcriptHash = computeOaciTranscriptHash({
        headerBytes, aad: aadBytes, recipientPublicKey: options.recipientPublicKey,
        hwPskPublicKey: useHwPsk ? options.hwPskPublicKey : undefined,
        ephemeralX25519Pub: capsule.subarray(0, 32), mlkemCiphertext: capsule.subarray(32),
        ephemeralP256Pub: useHwPsk ? ephP256Pk! : undefined
      })
      subkeys = deriveOaciSessionKeysOrtho(transcriptHash, ssComb)
    } else {
      const rawEnc =
        options.provider?.encapsulateRaw && options.ephemeralKemSeed64 === undefined
          ? options.provider.encapsulateRaw(suite.kem, options.recipientPublicKey)
          : pureTsKemEncapsRaw(suite.kem, options.recipientPublicKey, options.ephemeralKemSeed64)
      capsule = rawEnc.capsule
      xSs = rawEnc.x25519SharedSecret
      pqSs = rawEnc.mlkemSharedSecret
      recipientEntry = concatBytes(kid, capsule, useHwPsk ? ephP256Pk! : new Uint8Array(OA3E_WRAPPED_DEK_BYTES))
      transcriptHash = computeOaciTranscriptHash({
        headerBytes, aad: aadBytes, recipientPublicKey: options.recipientPublicKey,
        hwPskPublicKey: useHwPsk ? options.hwPskPublicKey : undefined,
        ephemeralX25519Pub: capsule.subarray(0, 32), mlkemCiphertext: capsule.subarray(32),
        ephemeralP256Pub: useHwPsk ? ephP256Pk! : undefined
      })
      ssMaster = combineOaciMasterSecret({
        transcriptHash, mlkemSharedSecret: pqSs, x25519SharedSecret: xSs,
        hwPskSharedSecret: pskEff, requireHwPsk: pskEff !== undefined
      })
      subkeys = deriveOaciSubkeys(ssMaster)
    }

    const headerHash = computeOa3eHeaderHash(headerBytes, recipientEntry)
    const commitTag = computeOa3eCommitTag(subkeys.kCommit, headerHash)
    const callerAadHash = blake3Hash(aadBytes, 32)
    const chunkParts: Array<Uint8Array> = [], chunkTags: Array<Uint8Array> = []
    const totalChunks = plaintext.length === 0 ? 1 : Math.ceil(plaintext.length / chunkSize)
    for (let k = 0; k < totalChunks; k++) {
      const ptChunk = plaintext.subarray(k * chunkSize, Math.min(plaintext.length, (k + 1) * chunkSize))
      const isFinal = k === totalChunks - 1 ? 1 : 0, chunkIndex = BigInt(k)
      const chunkKey = deriveOa3eChunkKey(subkeys.kReq, headerHash, chunkIndex, isFinal)
      try {
        const ctChunk = sealOa3eChunkAead(suite.aead, chunkKey, chunkIndex, buildOa3eChunkAad(headerHash, chunkIndex, isFinal, callerAadHash), ptChunk)
        chunkParts.push(ctChunk)
        chunkTags.push(ctChunk.subarray(ctChunk.length - OA3E_AEAD_TAG_BYTES))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    const parts: Array<Uint8Array> = [headerBytes, recipientEntry, commitTag, ...chunkParts]
    if (hasSig) {
      const provider = requireOa3eProvider(options.provider), sigKp = options.senderSigKeyPair!
      const sig = provider.signHybrid(suite.sig, sigKp.secretKey, buildOa3eSignatureTranscript(headerHash, commitTag, chunkTags))
      if (sig.ed25519Sig.length !== suite.ed25519SigBytes || sig.mldsaSig.length !== suite.mldsaSigBytes) {
        throw new Error(`Provider ${provider.name} returned invalid hybrid signature sizes`)
      }
      parts.push(computeOa3eKeyId(sigKp.publicKey), sig.ed25519Sig, sig.mldsaSig)
    }
    if (hasHashSig) {
      const sigDigest32 = blake3Hash(buildOa3eSignatureTranscript(headerHash, commitTag, chunkTags), 32)
      const hashSig = options.signHashSender!(sigDigest32)
      if (!isCanonicalHashSigSize(hashSig.hashSigAlg, hashSig.signature.length)) {
        throw new RangeError(`Invalid hash sender signature size ${hashSig.signature.length}`)
      }
      parts.push(new Uint8Array([hashSig.hashSigAlg]), writeU16Be(hashSig.signature.length), hashSig.signature)
    }
    return {
      envelope: concatBytes(...parts), headerBytes, headerHash, commitTag,
      recipientEntry, transcriptHash, subkeys, ephemeralP256PublicKey: ephP256Pk
    }
  } finally {
    for (const b of [xSs, pqSs, ssComb, pskEff, zHw, ssMaster]) zeroizeBytes(b)
  }
}

export const openOa3eHwPsk = (envelope: Uint8Array, options: OpenOa3eHwPskOptions): OpenOa3eHwPskResult => {
  const header = inspectOaciOa3eHeader(envelope), { suite } = header
  if (options.requireSenderSignature && !header.hasSenderSignature) throw new Error("Missing required PQ sender signature")
  if (options.requireHashSenderSignature && !header.hasHashSenderSignature) throw new Error("Missing required hash sender signature")
  if (header.hasOobPsk && (!options.oobPsk32 || options.oobPsk32.length !== 32)) {
    throw new Error("OA3E envelope requires 32-byte oobPsk32 (OA3E_FLAG_OOB_PSK set)")
  }
  const entry = header.recipients[0]!
  const ephX25519 = entry.kemCapsule.subarray(0, 32), kemCtTail = entry.kemCapsule.subarray(32)

  let zHw: Uint8Array | undefined, shouldZeroizeZHw = false
  if (header.hasHwPsk) {
    if (!options.hwPskPublicKey || !isValidP256PublicKey(options.hwPskPublicKey)) throw new Error("Invalid hwPskPublicKey")
    if (!entry.ephP256Pk || !isValidP256PublicKey(entry.ephP256Pk)) throw new Error("Invalid eph_p256_pk")
    if (options.hwPskSharedSecret !== undefined) {
      if (options.hwPskSharedSecret.length !== OA3E_P256_SS_BYTES) throw new Error("hwPskSharedSecret must be 32 bytes")
      zHw = options.hwPskSharedSecret
    } else if (options.hwPskSecretKey !== undefined) {
      zHw = p256Ecdh(options.hwPskSecretKey, entry.ephP256Pk)
      shouldZeroizeZHw = true
    } else {
      throw new Error("OA3E_FLAG_HW_PSK open requires hwPskSharedSecret or hwPskSecretKey")
    }
  }

  const aadBytes = normalizeOa3eAad(options.aad)
  let pskEff: Uint8Array | undefined, xSs: Uint8Array | undefined, pqSs: Uint8Array | undefined
  let ssComb: Uint8Array | undefined, ssMaster: Uint8Array | undefined
  try {
    pskEff = resolveOaciEffectivePsk(header.hasHwPsk, zHw, header.hasOobPsk, options.oobPsk32)
    let rxPub: Uint8Array, transcriptHash: Uint8Array, subkeys: OaciDerivedSubkeys

    if (header.suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
      const sk128 = options.recipientSecretKeyRaw ?? options.recipientKeyPair?.secretKey
      if (!sk128 || sk128.length !== OACI_ORTHO_XMH_SK_BYTES) {
        throw new Error("OA3E 0x0301 open requires 128-byte recipientSecretKeyRaw or recipientKeyPair.secretKey")
      }
      const dec = oaciOrthoXmhDecaps(sk128, entry.kemCapsule, pskEff)
      rxPub = dec.publicKey
      ssComb = dec.sharedSecret
      if (!constantTimeEqual(computeOa3eKeyId(rxPub), entry.recipientKid)) throw new Error("OA3E 0x0301 recipient key ID mismatch")
      transcriptHash = computeOaciTranscriptHash({
        headerBytes: header.headerBytes, aad: aadBytes, recipientPublicKey: rxPub,
        hwPskPublicKey: header.hasHwPsk ? options.hwPskPublicKey : undefined,
        ephemeralX25519Pub: ephX25519, mlkemCiphertext: kemCtTail,
        ephemeralP256Pub: header.hasHwPsk ? entry.ephP256Pk : undefined
      })
      subkeys = deriveOaciSessionKeysOrtho(transcriptHash, ssComb)
    } else {
      if (options.provider?.decapsulateRaw && options.recipientKeyPair !== undefined && options.recipientSecretKeyRaw === undefined) {
        rxPub = options.recipientKeyPair.publicKey
        if (!constantTimeEqual(computeOa3eKeyId(rxPub), entry.recipientKid)) throw new Error("OA3E recipient key ID mismatch")
        const rawDec = options.provider.decapsulateRaw(suite.kem, options.recipientKeyPair.secretKey, entry.kemCapsule)
        xSs = rawDec.x25519SharedSecret
        pqSs = rawDec.mlkemSharedSecret
      } else {
        const decoded = decodeRawOrProviderKemSk(suite.kem, options.recipientKeyPair, options.recipientSecretKeyRaw)
        rxPub = decoded.rxPub
        if (!constantTimeEqual(computeOa3eKeyId(rxPub), entry.recipientKid)) throw new Error("OA3E recipient key ID mismatch")
        xSs = x25519Ecdh(decoded.xSk, ephX25519)
        pqSs = mlkemDecapsInternal(suite.kem === "x25519-ml-kem-1024" ? 1024 : 768, decoded.pqDk, kemCtTail)
      }
      transcriptHash = computeOaciTranscriptHash({
        headerBytes: header.headerBytes, aad: aadBytes, recipientPublicKey: rxPub,
        hwPskPublicKey: header.hasHwPsk ? options.hwPskPublicKey : undefined,
        ephemeralX25519Pub: ephX25519, mlkemCiphertext: kemCtTail,
        ephemeralP256Pub: header.hasHwPsk ? entry.ephP256Pk : undefined
      })
      ssMaster = combineOaciMasterSecret({
        transcriptHash, mlkemSharedSecret: pqSs, x25519SharedSecret: xSs,
        hwPskSharedSecret: pskEff, requireHwPsk: pskEff !== undefined
      })
      subkeys = deriveOaciSubkeys(ssMaster)
    }

    if (!constantTimeEqual(header.commitTag, computeOa3eCommitTag(subkeys.kCommit, header.headerHash))) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E HW-PSK key commitment verification failed")
    }

    let payloadAndSigEnd = envelope.length, parsedHashSig: Oa3eHashSenderSignature | undefined
    if (header.hasHashSenderSignature) {
      const minOff = header.streamOffset + OA3E_AEAD_TAG_BYTES + (header.hasSenderSignature ? suite.sigTrailerBytes : 0)
      const parsed = parseTrailingHashSenderSig(envelope, minOff)
      payloadAndSigEnd = parsed.trailerStart
      parsedHashSig = parsed.hashSig
    }
    const streamEnd = header.hasSenderSignature ? payloadAndSigEnd - suite.sigTrailerBytes : payloadAndSigEnd
    if (streamEnd < header.streamOffset + OA3E_AEAD_TAG_BYTES) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E envelope truncated in chunk stream")
    }
    const streamBytes = envelope.subarray(header.streamOffset, streamEnd)
    const stride = header.chunkSize + OA3E_AEAD_TAG_BYTES, chunkCount = Math.ceil(streamBytes.length / stride)
    if (chunkCount === 0 || streamBytes.length - (chunkCount - 1) * stride < OA3E_AEAD_TAG_BYTES) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E malformed chunk stream")
    }

    const chunkTags: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cEnd = Math.min(streamBytes.length, (k + 1) * stride)
      chunkTags.push(streamBytes.subarray(cEnd - OA3E_AEAD_TAG_BYTES, cEnd))
    }

    let senderVerified = false, senderKid: Uint8Array | null = null
    if (header.hasSenderSignature) {
      senderKid = envelope.slice(streamEnd, streamEnd + OA3E_KID_BYTES)
      const edSig = envelope.subarray(streamEnd + OA3E_KID_BYTES, streamEnd + OA3E_KID_BYTES + suite.ed25519SigBytes)
      const mldsaSig = envelope.subarray(streamEnd + OA3E_KID_BYTES + suite.ed25519SigBytes, payloadAndSigEnd)
      if (options.senderSigPublicKey !== undefined) {
        if (!constantTimeEqual(senderKid, computeOa3eKeyId(options.senderSigPublicKey))) {
          zeroizeOaciSubkeys(subkeys)
          throw new Error("OA3E sender_kid mismatch")
        }
        const transcript = buildOa3eSignatureTranscript(header.headerHash, header.commitTag, chunkTags)
        if (!requireOa3eProvider(options.provider).verifyHybrid(suite.sig, options.senderSigPublicKey, transcript, { ed25519Sig: edSig, mldsaSig })) {
          zeroizeOaciSubkeys(subkeys)
          throw new Error("OA3E hybrid sender signature verification failed")
        }
        senderVerified = true
      } else if (options.requireSenderSignature) {
        zeroizeOaciSubkeys(subkeys)
        throw new Error("OA3E requireSenderSignature=true requires senderSigPublicKey")
      }
    }

    let hashSenderVerified: boolean | undefined
    if (header.hasHashSenderSignature && parsedHashSig !== undefined) {
      if (options.verifyHashSender !== undefined) {
        const sigDigest32 = blake3Hash(buildOa3eSignatureTranscript(header.headerHash, header.commitTag, chunkTags), 32)
        if (!options.verifyHashSender(sigDigest32, parsedHashSig)) {
          zeroizeOaciSubkeys(subkeys)
          throw new Error("OA3E hash-based sender signature verification failed")
        }
        hashSenderVerified = true
      } else if (options.requireHashSenderSignature) {
        zeroizeOaciSubkeys(subkeys)
        throw new Error("OA3E requireHashSenderSignature=true requires verifyHashSender callback")
      } else {
        hashSenderVerified = false
      }
    }

    const callerAadHash = blake3Hash(aadBytes, 32), plainChunks: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const ctChunk = streamBytes.subarray(k * stride, Math.min(streamBytes.length, (k + 1) * stride))
      const isFinal = k === chunkCount - 1 ? 1 : 0, chunkIndex = BigInt(k)
      const chunkKey = deriveOa3eChunkKey(subkeys.kReq, header.headerHash, chunkIndex, isFinal)
      try {
        plainChunks.push(openOa3eChunkAead(suite.aead, chunkKey, chunkIndex, buildOa3eChunkAad(header.headerHash, chunkIndex, isFinal, callerAadHash), ctChunk))
      } catch (err) {
        zeroizeOaciSubkeys(subkeys)
        throw err
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    return {
      plaintext: concatBytes(...plainChunks), header, senderVerified,
      ...(hashSenderVerified !== undefined ? { hashSenderVerified } : {}),
      ...(parsedHashSig !== undefined ? { hashSenderSignature: parsedHashSig } : {}),
      senderKid, chunkCount, transcriptHash, subkeys
    }
  } finally {
    for (const b of [xSs, pqSs, ssComb, pskEff, ssMaster]) zeroizeBytes(b)
    if (shouldZeroizeZHw) zeroizeBytes(zHw)
  }
}
