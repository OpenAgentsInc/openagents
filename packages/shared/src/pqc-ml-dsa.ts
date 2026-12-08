/**
 * Pure ES2022 NIST FIPS 204 ML-DSA (`ML-DSA-44`, `ML-DSA-65`, `ML-DSA-87`).
 *
 * Strictly isomorphic (zero `node:*` imports, zero Node `Buffer`, zero `.wasm`),
 * matching `vendor/coax/coax/lib/crypto/ml_dsa.coax` and NIST ACVP KATs byte-for-byte:
 *   - 8-layer NTT/INTT over `R_q = Z_8380417[X] / (X^256 + 1)`
 *   - Context-separated external ML-DSA (`0x00 || len(ctx) || ctx || M`)
 *   - Deterministic (`rnd = 0^32`) and hedged (`rnd <- CSPRNG(32)`) signing
 *   - Strict HintBitUnpack and infinity-norm verification (`||z||_inf < gamma1 - beta`)
 */

import { constantTimeEqual, randomBytes, zeroizeBytes } from "./e2ee-v3-primitives.ts"
import { Sha3Sponge, shake256Bytes } from "./pqc-sha3.ts"

export const MLDSA_Q = 8380417
const MLDSA_D = 13
const MLDSA_INTT_SCALE = 8347681 // 256^-1 mod 8380417

const MLDSA_ZETAS = new Uint32Array([
  1, 4808194, 3765607, 3761513, 5178923, 5496691, 5234739, 5178987,
  7778734, 3542485, 2682288, 2129892, 3764867, 7375178, 557458, 7159240,
  5010068, 4317364, 2663378, 6705802, 4855975, 7946292, 676590, 7044481,
  5152541, 1714295, 2453983, 1460718, 7737789, 4795319, 2815639, 2283733,
  3602218, 3182878, 2740543, 4793971, 5269599, 2101410, 3704823, 1159875,
  394148, 928749, 1095468, 4874037, 2071829, 4361428, 3241972, 2156050,
  3415069, 1759347, 7562881, 4805951, 3756790, 6444618, 6663429, 4430364,
  5483103, 3192354, 556856, 3870317, 2917338, 1853806, 3345963, 1858416,
  3073009, 1277625, 5744944, 3852015, 4183372, 5157610, 5258977, 8106357,
  2508980, 2028118, 1937570, 4564692, 2811291, 5396636, 7270901, 4158088,
  1528066, 482649, 1148858, 5418153, 7814814, 169688, 2462444, 5046034,
  4213992, 4892034, 1987814, 5183169, 1736313, 235407, 5130263, 3258457,
  5801164, 1787943, 5989328, 6125690, 3482206, 4197502, 7080401, 6018354,
  7062739, 2461387, 3035980, 621164, 3901472, 7153756, 2925816, 3374250,
  1356448, 5604662, 2683270, 5601629, 4912752, 2312838, 7727142, 7921254,
  348812, 8052569, 1011223, 6026202, 4561790, 6458164, 6143691, 1744507,
  1753, 6444997, 5720892, 6924527, 2660408, 6600190, 8321269, 2772600,
  1182243, 87208, 636927, 4415111, 4423672, 6084020, 5095502, 4663471,
  8352605, 822541, 1009365, 5926272, 6400920, 1596822, 4423473, 4620952,
  6695264, 4969849, 2678278, 4611469, 4829411, 635956, 8129971, 5925040,
  4234153, 6607829, 2192938, 6653329, 2387513, 4768667, 8111961, 5199961,
  3747250, 2296099, 1239911, 4541938, 3195676, 2642980, 1254190, 8368000,
  2998219, 141835, 8291116, 2513018, 7025525, 613238, 7070156, 6161950,
  7921677, 6458423, 4040196, 4908348, 2039144, 6500539, 7561656, 6201452,
  6757063, 2105286, 6006015, 6346610, 586241, 7200804, 527981, 5637006,
  6903432, 1994046, 2491325, 6987258, 507927, 7192532, 7655613, 6545891,
  5346675, 8041997, 2647994, 3009748, 5767564, 4148469, 749577, 4357667,
  3980599, 2569011, 6764887, 1723229, 1665318, 2028038, 1163598, 5011144,
  3994671, 8368538, 7009900, 3020393, 3363542, 214880, 545376, 7609976,
  3105558, 7277073, 508145, 7826699, 860144, 3430436, 140244, 6866265,
  6195333, 3123762, 2358373, 6187330, 5365997, 6663603, 2926054, 7987710,
  8077412, 3531229, 4405932, 4606686, 1900052, 7598542, 1054478, 7648983
])

export type MlDsaLevel = 44 | 65 | 87

interface MlDsaParams {
  readonly k: number
  readonly l: number
  readonly eta: number
  readonly tau: number
  readonly beta: number
  readonly gamma1: number
  readonly gamma2: number
  readonly omega: number
  readonly cTildeBytes: number
  readonly zBits: number
  readonly zPolyBytes: number
  readonly sBits: number
  readonly sPolyBytes: number
  readonly w1Bits: number
  readonly w1PolyBytes: number
  readonly pkBytes: number
  readonly skBytes: number
  readonly sigBytes: number
}

const MLDSA_PARAMS: Readonly<Record<MlDsaLevel, MlDsaParams>> = {
  44: {
    k: 4, l: 4, eta: 2, tau: 39, beta: 78,
    gamma1: 131072, gamma2: 95232, omega: 80,
    cTildeBytes: 32, zBits: 18, zPolyBytes: 576,
    sBits: 3, sPolyBytes: 96, w1Bits: 6, w1PolyBytes: 192,
    pkBytes: 1312, skBytes: 2560, sigBytes: 2420
  },
  65: {
    k: 6, l: 5, eta: 4, tau: 49, beta: 196,
    gamma1: 524288, gamma2: 261888, omega: 55,
    cTildeBytes: 48, zBits: 20, zPolyBytes: 640,
    sBits: 4, sPolyBytes: 128, w1Bits: 4, w1PolyBytes: 128,
    pkBytes: 1952, skBytes: 4032, sigBytes: 3309
  },
  87: {
    k: 8, l: 7, eta: 2, tau: 60, beta: 120,
    gamma1: 524288, gamma2: 261888, omega: 75,
    cTildeBytes: 64, zBits: 20, zPolyBytes: 640,
    sBits: 3, sPolyBytes: 96, w1Bits: 4, w1PolyBytes: 128,
    pkBytes: 2592, skBytes: 4896, sigBytes: 4627
  }
}

const addQ = (a: number, b: number): number => {
  const s = a + b
  return s >= MLDSA_Q ? s - MLDSA_Q : s
}

const subQ = (a: number, b: number): number => {
  const d = a - b
  return d < 0 ? d + MLDSA_Q : d
}

const negQ = (a: number): number => (a === 0 ? 0 : MLDSA_Q - a)

// Exact safe-integer multiplication mod 8380417 (8380416^2 = 7.023e13 < 2^53)
const mulQ = (a: number, b: number): number => (a * b) % MLDSA_Q

const fromSigned = (x: number): number => (x < 0 ? x + MLDSA_Q : x)

const toCentered = (r: number): number => (r > 4190208 ? r - MLDSA_Q : r)

const ntt = (w: Uint32Array): Uint32Array => {
  const r = new Uint32Array(w)
  let m = 0
  for (let span = 128; span >= 1; span >>= 1) {
    for (let start = 0; start < 256; start += 2 * span) {
      const z = MLDSA_ZETAS[++m]!
      for (let j = start; j < start + span; j++) {
        const t = mulQ(z, r[j + span]!)
        r[j + span] = subQ(r[j]!, t)
        r[j] = addQ(r[j]!, t)
      }
    }
  }
  return r
}

const intt = (w: Uint32Array): Uint32Array => {
  const r = new Uint32Array(w)
  let m = 256
  for (let span = 1; span < 256; span <<= 1) {
    for (let start = 0; start < 256; start += 2 * span) {
      const z = MLDSA_ZETAS[--m]!
      for (let j = start; j < start + span; j++) {
        const t = r[j]!
        r[j] = addQ(t, r[j + span]!)
        r[j + span] = mulQ(z, subQ(r[j + span]!, t))
      }
    }
  }
  for (let j = 0; j < 256; j++) {
    r[j] = mulQ(r[j]!, MLDSA_INTT_SCALE)
  }
  return r
}

const nttMul = (a: Uint32Array, b: Uint32Array): Uint32Array => {
  const r = new Uint32Array(256)
  for (let i = 0; i < 256; i++) r[i] = mulQ(a[i]!, b[i]!)
  return r
}

const polyAdd = (a: Uint32Array, b: Uint32Array): Uint32Array => {
  const r = new Uint32Array(256)
  for (let i = 0; i < 256; i++) r[i] = addQ(a[i]!, b[i]!)
  return r
}

const polySub = (a: Uint32Array, b: Uint32Array): Uint32Array => {
  const r = new Uint32Array(256)
  for (let i = 0; i < 256; i++) r[i] = subQ(a[i]!, b[i]!)
  return r
}

const sPolyToNtt = (s: Int32Array): Uint32Array => {
  const p = new Uint32Array(256)
  for (let i = 0; i < 256; i++) p[i] = fromSigned(s[i]!)
  return ntt(p)
}

const power2Round = (r: number): { readonly r1: number; readonly r0: number } => {
  const rem = r & 8191
  const r0 = rem > 4096 ? rem - 8192 : rem
  const r1 = (r - r0) >>> MLDSA_D
  return { r1, r0 }
}

const decompose = (r: number, gamma2: number): { readonly r1: number; readonly r0: number } => {
  const alpha = 2 * gamma2
  const rem = r % alpha
  let r0 = rem > gamma2 ? rem - alpha : rem
  if (r - r0 === MLDSA_Q - 1) {
    return { r1: 0, r0: r0 - 1 }
  }
  const r1 = (r - r0) / alpha
  return { r1, r0 }
}

const makeHint = (z: number, r: number, gamma2: number): number => {
  const r1 = decompose(r, gamma2).r1
  const v1 = decompose(addQ(r, z), gamma2).r1
  return r1 !== v1 ? 1 : 0
}

const useHint = (h: number, r: number, gamma2: number): number => {
  const sp = decompose(r, gamma2)
  if (h === 0) return sp.r1
  const m = gamma2 === 95232 ? 44 : 16
  return sp.r0 > 0 ? (sp.r1 + 1) % m : (sp.r1 + m - 1) % m
}

const simplePack = (w: Uint32Array, bitsPer: number, out: Uint8Array): void => {
  out.fill(0)
  for (let i = 0; i < 256; i++) {
    const val = w[i]!
    for (let j = 0; j < bitsPer; j++) {
      const bidx = i * bitsPer + j
      const bit = (val >>> j) & 1
      const bytePos = bidx >>> 3
      out[bytePos] = out[bytePos]! | (bit << (bidx & 7))
    }
  }
}

const simpleUnpack = (src: Uint8Array, bitsPer: number): Uint32Array => {
  const w = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let acc = 0
    for (let j = 0; j < bitsPer; j++) {
      const bidx = i * bitsPer + j
      const bit = (src[bidx >>> 3]! >>> (bidx & 7)) & 1
      acc |= bit << j
    }
    w[i] = acc >>> 0
  }
  return w
}

const bitPack = (w: Int32Array, b: number, bitsPer: number, out: Uint8Array): void => {
  out.fill(0)
  for (let i = 0; i < 256; i++) {
    const u = (b - w[i]!) >>> 0
    for (let j = 0; j < bitsPer; j++) {
      const bidx = i * bitsPer + j
      const bit = (u >>> j) & 1
      const bytePos = bidx >>> 3
      out[bytePos] = out[bytePos]! | (bit << (bidx & 7))
    }
  }
}

const bitUnpackFull = (src: Uint8Array, bitsPer: number): Int32Array => {
  const b = 1 << (bitsPer - 1)
  const w = new Int32Array(256)
  for (let i = 0; i < 256; i++) {
    let u = 0
    for (let j = 0; j < bitsPer; j++) {
      const bidx = i * bitsPer + j
      const bit = (src[bidx >>> 3]! >>> (bidx & 7)) & 1
      u |= bit << j
    }
    w[i] = b - (u >>> 0)
  }
  return w
}

const bitUnpackChecked = (
  src: Uint8Array,
  a: number,
  b: number,
  bitsPer: number
): Int32Array | null => {
  if (src.length !== 32 * bitsPer) return null
  const maxU = a + b
  const w = new Int32Array(256)
  for (let i = 0; i < 256; i++) {
    let u = 0
    for (let j = 0; j < bitsPer; j++) {
      const bidx = i * bitsPer + j
      const bit = (src[bidx >>> 3]! >>> (bidx & 7)) & 1
      u |= bit << j
    }
    const uUnsigned = u >>> 0
    if (uUnsigned > maxU) return null
    w[i] = b - uUnsigned
  }
  return w
}

const hintPack = (p: MlDsaParams, h: ReadonlyArray<Uint32Array>, out: Uint8Array): void => {
  out.fill(0)
  let idx = 0
  for (let i = 0; i < p.k; i++) {
    const hi = h[i]!
    for (let j = 0; j < 256; j++) {
      if (hi[j] !== 0) {
        out[idx++] = j
      }
    }
    out[p.omega + i] = idx
  }
}

const hintUnpack = (p: MlDsaParams, y: Uint8Array): Array<Uint32Array> | null => {
  if (y.length !== p.omega + p.k) return null
  const h: Array<Uint32Array> = []
  let idx = 0
  for (let i = 0; i < p.k; i++) {
    const hi = new Uint32Array(256)
    const endI = y[p.omega + i]!
    if (endI < idx || endI > p.omega) return null
    const first = idx
    while (idx < endI) {
      if (idx > first && y[idx - 1]! >= y[idx]!) return null
      hi[y[idx]!] = 1
      idx += 1
    }
    h.push(hi)
  }
  for (let i = idx; i < p.omega; i++) {
    if (y[i] !== 0) return null
  }
  return h
}

const rejNttPoly = (rho32: Uint8Array, colS: number, rowR: number): Uint32Array => {
  const sp = Sha3Sponge.shake128()
  try {
    sp.absorb(rho32)
    sp.absorb(new Uint8Array([colS & 0xff, rowR & 0xff]))
    const a = new Uint32Array(256)
    const b = new Uint8Array(3)
    let j = 0
    while (j < 256) {
      sp.squeezeInto(b)
      const z = b[0]! | (b[1]! << 8) | ((b[2]! & 0x7f) << 16)
      if (z < MLDSA_Q) a[j++] = z
    }
    return a
  } finally {
    sp.wipe()
  }
}

const rejBoundedPoly = (rhoPrime64: Uint8Array, nonce: number, eta: number): Int32Array => {
  const sp = Sha3Sponge.shake256()
  try {
    sp.absorb(rhoPrime64)
    sp.absorb(new Uint8Array([nonce & 0xff, (nonce >>> 8) & 0xff]))
    const s = new Int32Array(256)
    const byteBuf = new Uint8Array(1)
    let j = 0
    while (j < 256) {
      sp.squeezeInto(byteBuf)
      const z0 = byteBuf[0]! & 0x0f
      const z1 = byteBuf[0]! >>> 4
      for (let half = 0; half < 2; half++) {
        const zv = half === 0 ? z0 : z1
        if (eta === 2) {
          if (zv < 15 && j < 256) {
            const q5 = zv < 5 ? 0 : zv < 10 ? 1 : 2
            s[j++] = 2 - (zv - 5 * q5)
          }
        } else if (zv < 9 && j < 256) {
          s[j++] = 4 - zv
        }
      }
    }
    return s
  } finally {
    sp.wipe()
  }
}

const sampleInBall = (cTilde: Uint8Array, tau: number): Uint32Array => {
  const sp = Sha3Sponge.shake256()
  try {
    sp.absorb(cTilde)
    const signBytes = sp.squeeze(8)
    let signs = 0n
    for (let i = 0; i < 8; i++) {
      signs |= BigInt(signBytes[i]!) << BigInt(i * 8)
    }
    const c = new Uint32Array(256)
    const oneByte = new Uint8Array(1)
    let signPos = 0
    for (let i = 256 - tau; i < 256; i++) {
      sp.squeezeInto(oneByte)
      let j = oneByte[0]!
      while (j > i) {
        sp.squeezeInto(oneByte)
        j = oneByte[0]!
      }
      c[i] = c[j]!
      const bit = Number((signs >> BigInt(signPos++)) & 1n)
      c[j] = bit === 0 ? 1 : MLDSA_Q - 1
    }
    return c
  } finally {
    sp.wipe()
  }
}

const computeMuExt = (tr64: Uint8Array, msg: Uint8Array, ctx: Uint8Array): Uint8Array => {
  if (ctx.length > 255) {
    throw new RangeError(`ML-DSA context string must be <= 255 bytes (got ${ctx.length})`)
  }
  const sp = Sha3Sponge.shake256()
  try {
    sp.absorb(tr64)
    sp.absorb(new Uint8Array([0, ctx.length]))
    sp.absorb(ctx)
    sp.absorb(msg)
    return sp.squeeze(64)
  } finally {
    sp.wipe()
  }
}

export const mldsaKeygenInternal = (
  level: MlDsaLevel,
  seed32: Uint8Array
): { readonly pk: Uint8Array; readonly sk: Uint8Array } => {
  const p = MLDSA_PARAMS[level]
  if (seed32.length !== 32) {
    throw new RangeError(`ML-DSA-${level} keygen requires 32-byte seed (got ${seed32.length})`)
  }

  const seedIn = new Uint8Array(34)
  seedIn.set(seed32, 0)
  seedIn[32] = p.k
  seedIn[33] = p.l
  const expanded = shake256Bytes(seedIn, 128)
  zeroizeBytes(seedIn)

  const pk = new Uint8Array(p.pkBytes)
  const sk = new Uint8Array(p.skBytes)
  const s1Hat: Array<Uint32Array> = []

  try {
    const rho = expanded.subarray(0, 32)
    const rhoPrime = expanded.subarray(32, 96)
    const keyK = expanded.subarray(96, 128)

    pk.set(rho, 0)
    sk.set(rho, 0)
    sk.set(keyK, 32)

    const s1Off = 128
    for (let i = 0; i < p.l; i++) {
      const sp = rejBoundedPoly(rhoPrime, i, p.eta)
      bitPack(
        sp,
        p.eta,
        p.sBits,
        sk.subarray(s1Off + i * p.sPolyBytes, s1Off + (i + 1) * p.sPolyBytes)
      )
      s1Hat.push(sPolyToNtt(sp))
      sp.fill(0)
    }

    const s2Off = s1Off + p.l * p.sPolyBytes
    const t0Off = s2Off + p.k * p.sPolyBytes
    for (let i = 0; i < p.k; i++) {
      const sp2 = rejBoundedPoly(rhoPrime, p.l + i, p.eta)
      bitPack(
        sp2,
        p.eta,
        p.sBits,
        sk.subarray(s2Off + i * p.sPolyBytes, s2Off + (i + 1) * p.sPolyBytes)
      )

      let acc = new Uint32Array(256) as Uint32Array
      for (let j = 0; j < p.l; j++) {
        const aIj = rejNttPoly(rho, j, i)
        acc = polyAdd(acc, nttMul(aIj, s1Hat[j]!))
      }
      const as1 = intt(acc)

      const t1Poly = new Uint32Array(256)
      const t0Poly = new Int32Array(256)
      for (let cidx = 0; cidx < 256; cidx++) {
        const ti = addQ(as1[cidx]!, fromSigned(sp2[cidx]!))
        const pr = power2Round(ti)
        t1Poly[cidx] = pr.r1
        t0Poly[cidx] = pr.r0
      }
      simplePack(t1Poly, 10, pk.subarray(32 + i * 320, 32 + (i + 1) * 320))
      bitPack(t0Poly, 4096, MLDSA_D, sk.subarray(t0Off + i * 416, t0Off + (i + 1) * 416))
      sp2.fill(0)
      t0Poly.fill(0)
    }

    const tr = shake256Bytes(pk, 64)
    sk.set(tr, 64)
    return { pk, sk }
  } finally {
    zeroizeBytes(expanded)
    for (const poly of s1Hat) poly.fill(0)
  }
}

export const mldsaSignMu = (
  level: MlDsaLevel,
  sk: Uint8Array,
  mu64: Uint8Array,
  rnd32: Uint8Array
): Uint8Array => {
  const p = MLDSA_PARAMS[level]
  if (sk.length !== p.skBytes || mu64.length !== 64 || rnd32.length !== 32) {
    throw new RangeError(`Invalid ML-DSA-${level} sign input lengths`)
  }

  const s1Off = 128
  const s2Off = s1Off + p.l * p.sPolyBytes
  const t0Off = s2Off + p.k * p.sPolyBytes

  const s1Hat: Array<Uint32Array> = []
  const s2Hat: Array<Uint32Array> = []
  const t0Hat: Array<Uint32Array> = []

  for (let i = 0; i < p.l; i++) {
    const sp = bitUnpackChecked(
      sk.subarray(s1Off + i * p.sPolyBytes, s1Off + (i + 1) * p.sPolyBytes),
      p.eta,
      p.eta,
      p.sBits
    )
    if (!sp) throw new Error(`ML-DSA-${level} corrupted s1 in secret key`)
    s1Hat.push(sPolyToNtt(sp))
    sp.fill(0)
  }
  for (let i = 0; i < p.k; i++) {
    const sp = bitUnpackChecked(
      sk.subarray(s2Off + i * p.sPolyBytes, s2Off + (i + 1) * p.sPolyBytes),
      p.eta,
      p.eta,
      p.sBits
    )
    if (!sp) throw new Error(`ML-DSA-${level} corrupted s2 in secret key`)
    s2Hat.push(sPolyToNtt(sp))
    sp.fill(0)
  }
  for (let i = 0; i < p.k; i++) {
    const t0Sp = bitUnpackFull(sk.subarray(t0Off + i * 416, t0Off + (i + 1) * 416), MLDSA_D)
    t0Hat.push(sPolyToNtt(t0Sp))
    t0Sp.fill(0)
  }

  const rho = sk.subarray(0, 32)
  const aHat: Array<Uint32Array> = []
  for (let r = 0; r < p.k; r++) {
    for (let s = 0; s < p.l; s++) {
      aHat.push(rejNttPoly(rho, s, r))
    }
  }

  const spRpp = Sha3Sponge.shake256()
  spRpp.absorb(sk.subarray(32, 64))
  spRpp.absorb(rnd32)
  spRpp.absorb(mu64)
  const rhoPp = spRpp.squeeze(64)
  spRpp.wipe()

  const sig = new Uint8Array(p.sigBytes)
  const w1Buf = new Uint8Array(p.w1PolyBytes)
  const yBuf = new Uint8Array(p.zPolyBytes)
  const zBound = p.gamma1 - p.beta
  const r0Bound = p.gamma2 - p.beta

  try {
    let kappa = 0
    for (let attempt = 0; attempt < 256; attempt++) {
      const y: Array<Int32Array> = []
      const yHat: Array<Uint32Array> = []
      for (let r = 0; r < p.l; r++) {
        const spM = Sha3Sponge.shake256()
        spM.absorb(rhoPp)
        const idx = kappa + r
        spM.absorb(new Uint8Array([idx & 0xff, (idx >>> 8) & 0xff]))
        spM.squeezeInto(yBuf)
        spM.wipe()
        const yPoly = bitUnpackFull(yBuf, p.zBits)
        y.push(yPoly)
        yHat.push(sPolyToNtt(yPoly))
      }
      kappa += p.l

      const spC = Sha3Sponge.shake256()
      spC.absorb(mu64)
      const w: Array<Uint32Array> = []
      const w1Poly = new Uint32Array(256)
      for (let i = 0; i < p.k; i++) {
        let acc = new Uint32Array(256) as Uint32Array
        for (let j = 0; j < p.l; j++) {
          acc = polyAdd(acc, nttMul(aHat[i * p.l + j]!, yHat[j]!))
        }
        const wI = intt(acc)
        w.push(wI)
        for (let cidx = 0; cidx < 256; cidx++) {
          w1Poly[cidx] = decompose(wI[cidx]!, p.gamma2).r1
        }
        simplePack(w1Poly, p.w1Bits, w1Buf)
        spC.absorb(w1Buf)
      }
      spC.squeezeInto(sig.subarray(0, p.cTildeBytes))
      spC.wipe()

      const cHat = ntt(sampleInBall(sig.subarray(0, p.cTildeBytes), p.tau))

      let rejected = false
      const zVec: Array<Int32Array> = []
      for (let j = 0; j < p.l; j++) {
        const cs1 = intt(nttMul(cHat, s1Hat[j]!))
        const zPoly = new Int32Array(256)
        for (let cidx = 0; cidx < 256; cidx++) {
          const zc = y[j]![cidx]! + toCentered(cs1[cidx]!)
          zPoly[cidx] = zc
          if (Math.abs(zc) >= zBound) rejected = true
        }
        zVec.push(zPoly)
      }

      const wcs2: Array<Uint32Array> = []
      for (let i = 0; i < p.k; i++) {
        const cs2 = intt(nttMul(cHat, s2Hat[i]!))
        const wMinusCs2 = polySub(w[i]!, cs2)
        wcs2.push(wMinusCs2)
        for (let cidx = 0; cidx < 256; cidx++) {
          const r0 = decompose(wMinusCs2[cidx]!, p.gamma2).r0
          if (Math.abs(r0) >= r0Bound) rejected = true
        }
      }

      if (rejected) continue

      const hVec: Array<Uint32Array> = []
      let hintOnes = 0
      for (let i = 0; i < p.k; i++) {
        const ct0 = intt(nttMul(cHat, t0Hat[i]!))
        const hPoly = new Uint32Array(256)
        for (let cidx = 0; cidx < 256; cidx++) {
          if (Math.abs(toCentered(ct0[cidx]!)) >= p.gamma2) {
            rejected = true
          }
          const hv = makeHint(negQ(ct0[cidx]!), addQ(wcs2[i]![cidx]!, ct0[cidx]!), p.gamma2)
          hPoly[cidx] = hv
          hintOnes += hv
        }
        hVec.push(hPoly)
      }

      if (rejected || hintOnes > p.omega) continue

      const zOff = p.cTildeBytes
      for (let j = 0; j < p.l; j++) {
        bitPack(
          zVec[j]!,
          p.gamma1,
          p.zBits,
          sig.subarray(zOff + j * p.zPolyBytes, zOff + (j + 1) * p.zPolyBytes)
        )
      }
      const hOff = zOff + p.l * p.zPolyBytes
      hintPack(p, hVec, sig.subarray(hOff, hOff + p.omega + p.k))
      return sig
    }
    throw new Error(`ML-DSA-${level} rejection sampling exceeded iteration cap`)
  } finally {
    zeroizeBytes(rhoPp)
    zeroizeBytes(yBuf)
    for (const poly of s1Hat) poly.fill(0)
    for (const poly of s2Hat) poly.fill(0)
    for (const poly of t0Hat) poly.fill(0)
  }
}

export const mldsaSignExt = (
  level: MlDsaLevel,
  sk: Uint8Array,
  msg: Uint8Array,
  ctx: Uint8Array = new Uint8Array(0),
  rnd32?: Uint8Array
): Uint8Array => {
  const p = MLDSA_PARAMS[level]
  if (sk.length !== p.skBytes) {
    throw new RangeError(`ML-DSA-${level} sk must be ${p.skBytes} bytes (got ${sk.length})`)
  }
  const mu = computeMuExt(sk.subarray(64, 128), msg, ctx)
  const rnd = rnd32 ? new Uint8Array(rnd32) : randomBytes(32)
  try {
    return mldsaSignMu(level, sk, mu, rnd)
  } finally {
    zeroizeBytes(mu)
    zeroizeBytes(rnd)
  }
}

export const mldsaVerifyExt = (
  level: MlDsaLevel,
  pk: Uint8Array,
  msg: Uint8Array,
  sig: Uint8Array,
  ctx: Uint8Array = new Uint8Array(0)
): boolean => {
  const p = MLDSA_PARAMS[level]
  if (pk.length !== p.pkBytes || sig.length !== p.sigBytes || ctx.length > 255) {
    return false
  }

  const zOff = p.cTildeBytes
  const hOff = zOff + p.l * p.zPolyBytes
  const zBound = p.gamma1 - p.beta
  const zHat: Array<Uint32Array> = []

  for (let j = 0; j < p.l; j++) {
    const zPoly = bitUnpackFull(
      sig.subarray(zOff + j * p.zPolyBytes, zOff + (j + 1) * p.zPolyBytes),
      p.zBits
    )
    for (let cidx = 0; cidx < 256; cidx++) {
      if (Math.abs(zPoly[cidx]!) >= zBound) return false
    }
    zHat.push(sPolyToNtt(zPoly))
  }

  const hVec = hintUnpack(p, sig.subarray(hOff, p.sigBytes))
  if (!hVec) return false

  const tr = shake256Bytes(pk, 64)
  const mu = computeMuExt(tr, msg, ctx)
  const cHat = ntt(sampleInBall(sig.subarray(0, p.cTildeBytes), p.tau))

  const spC = Sha3Sponge.shake256()
  try {
    spC.absorb(mu)
    const w1Buf = new Uint8Array(p.w1PolyBytes)
    const w1Prime = new Uint32Array(256)
    const rho = pk.subarray(0, 32)

    for (let i = 0; i < p.k; i++) {
      let acc = new Uint32Array(256) as Uint32Array
      for (let j = 0; j < p.l; j++) {
        const aIj = rejNttPoly(rho, j, i)
        acc = polyAdd(acc, nttMul(aIj, zHat[j]!))
      }
      const t1I = simpleUnpack(pk.subarray(32 + i * 320, 32 + (i + 1) * 320), 10)
      for (let cidx = 0; cidx < 256; cidx++) {
        t1I[cidx] = (t1I[cidx]! << MLDSA_D) >>> 0
      }
      const ct1 = nttMul(cHat, ntt(t1I))
      const wApprox = intt(polySub(acc, ct1))

      const hI = hVec[i]!
      for (let cidx = 0; cidx < 256; cidx++) {
        w1Prime[cidx] = useHint(hI[cidx]!, wApprox[cidx]!, p.gamma2)
      }
      simplePack(w1Prime, p.w1Bits, w1Buf)
      spC.absorb(w1Buf)
    }

    const cTildePrime = spC.squeeze(p.cTildeBytes)
    return constantTimeEqual(sig.subarray(0, p.cTildeBytes), cTildePrime)
  } finally {
    spC.wipe()
  }
}

export const mldsaKeygen = (
  level: MlDsaLevel
): { readonly pk: Uint8Array; readonly sk: Uint8Array } => {
  const seed = randomBytes(32)
  try {
    return mldsaKeygenInternal(level, seed)
  } finally {
    zeroizeBytes(seed)
  }
}
