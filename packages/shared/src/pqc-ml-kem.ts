/**
 * Pure ES2022 NIST FIPS 203 ML-KEM (`ML-KEM-512`, `ML-KEM-768`, `ML-KEM-1024`).
 *
 * Strictly isomorphic (zero `node:*` imports, zero Node `Buffer`, zero `.wasm`),
 * matching `vendor/coax/coax/lib/crypto/ml_kem.coax` and NIST ACVP KATs byte-for-byte:
 *   - Canonical encapsulation key modulus check (`d0 < 3329 && d1 < 3329`, FIPS 203 §7.2)
 *   - Embedded `ek` and `H(ek)` verification in decapsulation (FIPS 203 §7.3)
 *   - Constant-time implicit rejection (`J(z || c) = SHAKE256(z || c, 32)`) on bad ciphertexts
 */

import { constantTimeEqual, randomBytes, zeroizeBytes } from "./e2ee-v3-primitives.ts"
import { Sha3Sponge, sha3_256Bytes, sha3_512Bytes } from "./pqc-sha3.ts"

export const MLKEM_Q = 3329
const MLKEM_INTT_SCALE = 3303 // 128^-1 mod 3329

const MLKEM_ZETAS = new Uint16Array([
  1, 1729, 2580, 3289, 2642, 630, 1897, 848, 1062, 1919, 193, 797, 2786, 3260, 569, 1746,
  296, 2447, 1339, 1476, 3046, 56, 2240, 1333, 1426, 2094, 535, 2882, 2393, 2879, 1974, 821,
  289, 331, 3253, 1756, 1197, 2304, 2277, 2055, 650, 1977, 2513, 632, 2865, 33, 1320, 1915,
  2319, 1435, 807, 452, 1438, 2868, 1534, 2402, 2647, 2617, 1481, 648, 2474, 3110, 1227, 910,
  17, 2761, 583, 2649, 1637, 723, 2288, 1100, 1409, 2662, 3281, 233, 756, 2156, 3015, 3050,
  1703, 1651, 2789, 1789, 1847, 952, 1461, 2687, 939, 2308, 2437, 2388, 733, 2337, 268, 641,
  1584, 2298, 2037, 3220, 375, 2549, 2090, 1645, 1063, 319, 2773, 757, 2099, 561, 2466, 2594,
  2804, 1092, 403, 1026, 1143, 2150, 2775, 886, 1722, 1212, 1874, 1029, 2110, 2935, 885, 2154
])

export type MlKemLevel = 512 | 768 | 1024

interface MlKemParams {
  readonly k: number
  readonly eta1: number
  readonly eta2: number
  readonly du: number
  readonly dv: number
  readonly ekBytes: number
  readonly dkBytes: number
  readonly ctBytes: number
}

const MLKEM_PARAMS: Readonly<Record<MlKemLevel, MlKemParams>> = {
  512: { k: 2, eta1: 3, eta2: 2, du: 10, dv: 4, ekBytes: 800, dkBytes: 1632, ctBytes: 768 },
  768: { k: 3, eta1: 2, eta2: 2, du: 10, dv: 4, ekBytes: 1184, dkBytes: 2400, ctBytes: 1088 },
  1024: { k: 4, eta1: 2, eta2: 2, du: 11, dv: 5, ekBytes: 1568, dkBytes: 3168, ctBytes: 1568 }
}

const modQ = (x: number): number => x % MLKEM_Q
const addQ = (a: number, b: number): number => {
  const s = a + b
  return s >= MLKEM_Q ? s - MLKEM_Q : s
}
const subQ = (a: number, b: number): number => {
  const d = a - b
  return d < 0 ? d + MLKEM_Q : d
}
const mulQ = (a: number, b: number): number => (a * b) % MLKEM_Q

const compressD = (x: number, d: number): number => {
  const mask = (1 << d) - 1
  return Math.trunc(((x << d) + 1664) / MLKEM_Q) & mask
}

const decompressD = (y: number, d: number): number => {
  const half = 1 << (d - 1)
  return (y * MLKEM_Q + half) >>> d
}

const ntt = (f: Uint16Array): Uint16Array => {
  const r = new Uint16Array(f)
  let idx = 1
  for (let span = 128; span >= 2; span >>= 1) {
    for (let start = 0; start < 256; start += 2 * span) {
      const zeta = MLKEM_ZETAS[idx++]!
      for (let j = start; j < start + span; j++) {
        const t = mulQ(zeta, r[j + span]!)
        r[j + span] = subQ(r[j]!, t)
        r[j] = addQ(r[j]!, t)
      }
    }
  }
  return r
}

const intt = (f: Uint16Array): Uint16Array => {
  const r = new Uint16Array(f)
  let idx = 127
  for (let span = 2; span < 256; span <<= 1) {
    for (let start = 0; start < 256; start += 2 * span) {
      const zeta = MLKEM_ZETAS[idx--]!
      for (let j = start; j < start + span; j++) {
        const t = r[j]!
        r[j] = addQ(t, r[j + span]!)
        r[j + span] = mulQ(zeta, subQ(r[j + span]!, t))
      }
    }
  }
  for (let j = 0; j < 256; j++) {
    r[j] = mulQ(r[j]!, MLKEM_INTT_SCALE)
  }
  return r
}

const nttMul = (a: Uint16Array, b: Uint16Array): Uint16Array => {
  const h = new Uint16Array(256)
  for (let i = 0; i < 128; i++) {
    const z = MLKEM_ZETAS[64 + (i >>> 1)]!
    const gamma = (i & 1) === 0 ? z : MLKEM_Q - z
    const a0 = a[2 * i]!
    const a1 = a[2 * i + 1]!
    const b0 = b[2 * i]!
    const b1 = b[2 * i + 1]!
    const a1b1g = mulQ(a1, b1) * gamma
    h[2 * i] = modQ(a0 * b0 + a1b1g)
    h[2 * i + 1] = modQ(a0 * b1 + a1 * b0)
  }
  return h
}

const polyAdd = (a: Uint16Array, b: Uint16Array): Uint16Array => {
  const r = new Uint16Array(256)
  for (let i = 0; i < 256; i++) r[i] = addQ(a[i]!, b[i]!)
  return r
}

const polySub = (a: Uint16Array, b: Uint16Array): Uint16Array => {
  const r = new Uint16Array(256)
  for (let i = 0; i < 256; i++) r[i] = subQ(a[i]!, b[i]!)
  return r
}

const byteEncode = (f: Uint16Array, d: number, out: Uint8Array): void => {
  out.fill(0)
  for (let i = 0; i < 256; i++) {
    const val = f[i]!
    for (let j = 0; j < d; j++) {
      const bitIdx = i * d + j
      const bit = (val >>> j) & 1
      const bytePos = bitIdx >>> 3
      out[bytePos] = out[bytePos]! | (bit << (bitIdx & 7))
    }
  }
}

const byteDecode = (src: Uint8Array, d: number): Uint16Array => {
  const f = new Uint16Array(256)
  for (let i = 0; i < 256; i++) {
    let acc = 0
    for (let j = 0; j < d; j++) {
      const bitIdx = i * d + j
      const bit = (src[bitIdx >>> 3]! >>> (bitIdx & 7)) & 1
      acc |= bit << j
    }
    f[i] = d === 12 ? modQ(acc) : acc
  }
  return f
}

const decode12Checked = (src: Uint8Array): Uint16Array | null => {
  if (src.length !== 384) return null
  const f = new Uint16Array(256)
  for (let i = 0; i < 128; i++) {
    const b0 = src[3 * i]!
    const b1 = src[3 * i + 1]!
    const b2 = src[3 * i + 2]!
    const d0 = b0 | ((b1 & 0x0f) << 8)
    const d1 = (b1 >>> 4) | (b2 << 4)
    if (d0 >= MLKEM_Q || d1 >= MLKEM_Q) return null
    f[2 * i] = d0
    f[2 * i + 1] = d1
  }
  return f
}

const sampleNtt = (rho32: Uint8Array, col: number, row: number): Uint16Array => {
  const sp = Sha3Sponge.shake128()
  try {
    sp.absorb(rho32)
    sp.absorb(new Uint8Array([col & 0xff, row & 0xff]))
    const a = new Uint16Array(256)
    const buf = new Uint8Array(3)
    let j = 0
    while (j < 256) {
      sp.squeezeInto(buf)
      const d1 = buf[0]! | ((buf[1]! & 0x0f) << 8)
      const d2 = (buf[1]! >>> 4) | (buf[2]! << 4)
      if (d1 < MLKEM_Q) a[j++] = d1
      if (d2 < MLKEM_Q && j < 256) a[j++] = d2
    }
    return a
  } finally {
    sp.wipe()
  }
}

const sampleCbd = (sigma32: Uint8Array, nonce: number, eta: number): Uint16Array => {
  const sp = Sha3Sponge.shake256()
  const prfOut = new Uint8Array(64 * eta)
  try {
    sp.absorb(sigma32)
    sp.absorb(new Uint8Array([nonce & 0xff]))
    sp.squeezeInto(prfOut)
    const f = new Uint16Array(256)
    for (let i = 0; i < 256; i++) {
      let x = 0
      let y = 0
      const base = 2 * i * eta
      for (let j = 0; j < eta; j++) {
        const bx = base + j
        const by = base + eta + j
        x += (prfOut[bx >>> 3]! >>> (bx & 7)) & 1
        y += (prfOut[by >>> 3]! >>> (by & 7)) & 1
      }
      f[i] = modQ(x + MLKEM_Q - y)
    }
    return f
  } finally {
    sp.wipe()
    zeroizeBytes(prfOut)
  }
}

const pkeEncrypt = (
  p: MlKemParams,
  tHat: ReadonlyArray<Uint16Array>,
  rho32: Uint8Array,
  m32: Uint8Array,
  r32: Uint8Array
): Uint8Array => {
  const ct = new Uint8Array(p.ctBytes)
  const yHat: Array<Uint16Array> = []
  const e1: Array<Uint16Array> = []
  let nonce = 0
  for (let i = 0; i < p.k; i++) {
    yHat.push(ntt(sampleCbd(r32, nonce++, p.eta1)))
  }
  for (let i = 0; i < p.k; i++) {
    e1.push(sampleCbd(r32, nonce++, p.eta2))
  }
  const e2 = sampleCbd(r32, nonce, p.eta2)

  const uComp = new Uint16Array(256)
  for (let i = 0; i < p.k; i++) {
    let acc = new Uint16Array(256) as Uint16Array
    for (let j = 0; j < p.k; j++) {
      const aJi = sampleNtt(rho32, i, j)
      acc = polyAdd(acc, nttMul(aJi, yHat[j]!))
    }
    const uI = polyAdd(intt(acc), e1[i]!)
    for (let c = 0; c < 256; c++) uComp[c] = compressD(uI[c]!, p.du)
    byteEncode(uComp, p.du, ct.subarray(i * 32 * p.du, (i + 1) * 32 * p.du))
  }

  const mu = byteDecode(m32, 1)
  for (let c = 0; c < 256; c++) mu[c] = decompressD(mu[c]!, 1)

  let vAcc = new Uint16Array(256) as Uint16Array
  for (let j = 0; j < p.k; j++) {
    vAcc = polyAdd(vAcc, nttMul(tHat[j]!, yHat[j]!))
  }
  const v = polyAdd(polyAdd(intt(vAcc), e2), mu)
  const vComp = new Uint16Array(256)
  for (let c = 0; c < 256; c++) vComp[c] = compressD(v[c]!, p.dv)
  const uTotal = p.k * 32 * p.du
  byteEncode(vComp, p.dv, ct.subarray(uTotal, uTotal + 32 * p.dv))

  for (const poly of yHat) poly.fill(0)
  for (const poly of e1) poly.fill(0)
  e2.fill(0)
  mu.fill(0)
  return ct
}

const pkeDecrypt = (p: MlKemParams, dkPke: Uint8Array, ct: Uint8Array): Uint8Array => {
  const sHat: Array<Uint16Array> = []
  for (let i = 0; i < p.k; i++) {
    sHat.push(byteDecode(dkPke.subarray(i * 384, (i + 1) * 384), 12))
  }

  let sDotU = new Uint16Array(256) as Uint16Array
  for (let i = 0; i < p.k; i++) {
    const uI = byteDecode(ct.subarray(i * 32 * p.du, (i + 1) * 32 * p.du), p.du)
    for (let c = 0; c < 256; c++) uI[c] = decompressD(uI[c]!, p.du)
    sDotU = polyAdd(sDotU, nttMul(sHat[i]!, ntt(uI)))
  }

  const uTotal = p.k * 32 * p.du
  const vPrime = byteDecode(ct.subarray(uTotal, uTotal + 32 * p.dv), p.dv)
  for (let c = 0; c < 256; c++) vPrime[c] = decompressD(vPrime[c]!, p.dv)

  const w = polySub(vPrime, intt(sDotU))
  for (let c = 0; c < 256; c++) w[c] = compressD(w[c]!, 1)
  const mOut = new Uint8Array(32)
  byteEncode(w, 1, mOut)

  for (const poly of sHat) poly.fill(0)
  w.fill(0)
  return mOut
}

export const mlkemKeygenInternal = (
  level: MlKemLevel,
  seed64: Uint8Array
): { readonly ek: Uint8Array; readonly dk: Uint8Array } => {
  const p = MLKEM_PARAMS[level]
  if (seed64.length !== 64) {
    throw new RangeError(`ML-KEM-${level} keygen requires 64-byte seed (got ${seed64.length})`)
  }
  const ek = new Uint8Array(p.ekBytes)
  const dk = new Uint8Array(p.dkBytes)

  const gIn = new Uint8Array(33)
  gIn.set(seed64.subarray(0, 32), 0)
  gIn[32] = p.k
  const rhoSigma = sha3_512Bytes(gIn)
  zeroizeBytes(gIn)

  const rho = rhoSigma.subarray(0, 32)
  const sigma = rhoSigma.subarray(32, 64)
  const sHat: Array<Uint16Array> = []
  const eHat: Array<Uint16Array> = []

  try {
    let nonce = 0
    for (let i = 0; i < p.k; i++) {
      sHat.push(ntt(sampleCbd(sigma, nonce++, p.eta1)))
    }
    for (let i = 0; i < p.k; i++) {
      eHat.push(ntt(sampleCbd(sigma, nonce++, p.eta1)))
    }

    for (let i = 0; i < p.k; i++) {
      let acc = new Uint16Array(256) as Uint16Array
      for (let j = 0; j < p.k; j++) {
        const aIj = sampleNtt(rho, j, i)
        acc = polyAdd(acc, nttMul(aIj, sHat[j]!))
      }
      const tI = polyAdd(acc, eHat[i]!)
      byteEncode(tI, 12, ek.subarray(i * 384, (i + 1) * 384))
      byteEncode(sHat[i]!, 12, dk.subarray(i * 384, (i + 1) * 384))
    }
    ek.set(rho, 384 * p.k)

    const ekOff = 384 * p.k
    dk.set(ek, ekOff)
    const hOff = ekOff + p.ekBytes
    const hEk = sha3_256Bytes(ek)
    dk.set(hEk, hOff)
    dk.set(seed64.subarray(32, 64), hOff + 32)
    return { ek, dk }
  } finally {
    zeroizeBytes(rhoSigma)
    for (const poly of sHat) poly.fill(0)
    for (const poly of eHat) poly.fill(0)
  }
}

export const mlkemEncapsInternal = (
  level: MlKemLevel,
  ek: Uint8Array,
  m32: Uint8Array
): { readonly ciphertext: Uint8Array; readonly sharedSecret: Uint8Array } => {
  const p = MLKEM_PARAMS[level]
  if (ek.length !== p.ekBytes) {
    throw new RangeError(`ML-KEM-${level} ek must be ${p.ekBytes} bytes (got ${ek.length})`)
  }
  if (m32.length !== 32) {
    throw new RangeError(`ML-KEM-${level} encaps randomness must be 32 bytes (got ${m32.length})`)
  }
  const tHat: Array<Uint16Array> = []
  for (let i = 0; i < p.k; i++) {
    const decoded = decode12Checked(ek.subarray(i * 384, (i + 1) * 384))
    if (!decoded) {
      throw new Error(`ML-KEM-${level} non-canonical encapsulation key rejected (FIPS 203 §7.2)`)
    }
    tHat.push(decoded)
  }

  const hEk = sha3_256Bytes(ek)
  const kr = sha3_512Bytes(m32, hEk)
  try {
    const ciphertext = pkeEncrypt(
      p,
      tHat,
      ek.subarray(384 * p.k, 384 * p.k + 32),
      m32,
      kr.subarray(32, 64)
    )
    const sharedSecret = kr.slice(0, 32)
    return { ciphertext, sharedSecret }
  } finally {
    zeroizeBytes(kr)
  }
}

export const mlkemDecapsInternal = (
  level: MlKemLevel,
  dk: Uint8Array,
  ciphertext: Uint8Array
): Uint8Array => {
  const p = MLKEM_PARAMS[level]
  if (dk.length !== p.dkBytes) {
    throw new RangeError(`ML-KEM-${level} dk must be ${p.dkBytes} bytes (got ${dk.length})`)
  }
  if (ciphertext.length !== p.ctBytes) {
    throw new RangeError(
      `ML-KEM-${level} ciphertext must be ${p.ctBytes} bytes (got ${ciphertext.length})`
    )
  }

  const ekOff = 384 * p.k
  const hOff = ekOff + p.ekBytes
  const zOff = hOff + 32
  const ek = dk.subarray(ekOff, hOff)
  const hStored = dk.subarray(hOff, zOff)
  const z = dk.subarray(zOff, zOff + 32)

  const tHat: Array<Uint16Array> = []
  for (let i = 0; i < p.k; i++) {
    const decoded = decode12Checked(ek.subarray(i * 384, (i + 1) * 384))
    if (!decoded) {
      throw new Error(`ML-KEM-${level} corrupted embedded ek in dk (FIPS 203 §7.3)`)
    }
    tHat.push(decoded)
  }
  const hCheck = sha3_256Bytes(ek)
  if (!constantTimeEqual(hCheck, hStored)) {
    throw new Error(`ML-KEM-${level} embedded H(ek) mismatch in dk (FIPS 203 §7.3)`)
  }

  const mPrime = pkeDecrypt(p, dk.subarray(0, ekOff), ciphertext)
  const krPrime = sha3_512Bytes(mPrime, hStored)

  const sp = Sha3Sponge.shake256()
  let kBar: Uint8Array | null = null
  try {
    sp.absorb(z)
    sp.absorb(ciphertext)
    kBar = sp.squeeze(32)

    const ctPrime = pkeEncrypt(
      p,
      tHat,
      ek.subarray(384 * p.k, 384 * p.k + 32),
      mPrime,
      krPrime.subarray(32, 64)
    )

    const ok = constantTimeEqual(ciphertext, ctPrime)
    const out = new Uint8Array(32)
    const mask = ok ? 0xff : 0x00
    for (let i = 0; i < 32; i++) {
      out[i] = (krPrime[i]! & mask) | (kBar[i]! & (~mask & 0xff))
    }
    return out
  } finally {
    sp.wipe()
    zeroizeBytes(mPrime)
    zeroizeBytes(krPrime)
    zeroizeBytes(kBar)
  }
}

export const mlkemKeygen = (
  level: MlKemLevel
): { readonly ek: Uint8Array; readonly dk: Uint8Array } => {
  const seed = randomBytes(64)
  try {
    return mlkemKeygenInternal(level, seed)
  } finally {
    zeroizeBytes(seed)
  }
}

export const mlkemEncaps = (
  level: MlKemLevel,
  ek: Uint8Array
): { readonly ciphertext: Uint8Array; readonly sharedSecret: Uint8Array } => {
  const m = randomBytes(32)
  try {
    return mlkemEncapsInternal(level, ek, m)
  } finally {
    zeroizeBytes(m)
  }
}
