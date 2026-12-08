/**
 * Pure ES2022 RFC 7748 X25519 (with low-order all-zero rejection) and
 * RFC 8032 pure Ed25519 (strict canonical S < L, canonical non-small-order A,
 * cofactorless verification matching `vendor/coax/coax/lib/crypto/{x25519,ed25519}.coax`).
 *
 * Strictly isomorphic: zero `node:*` imports, zero Node `Buffer`, zero `.wasm`.
 */

import { constantTimeEqual, zeroizeBytes } from "./e2ee-v3-primitives.ts"
import { sha512Bytes } from "./pqc-sha3.ts"

const FIELD_P = (1n << 255n) - 19n
const ED_L = (1n << 252n) + 27742317777372353535851937790883648493n
const X25519_A24 = 121665n

const modP = (a: bigint): bigint => {
  const r = a % FIELD_P
  return r < 0n ? r + FIELD_P : r
}

const modL = (a: bigint): bigint => {
  const r = a % ED_L
  return r < 0n ? r + ED_L : r
}

const modPowP = (base: bigint, exp: bigint): bigint => {
  let result = 1n
  let b = modP(base)
  let e = exp
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % FIELD_P
    }
    b = (b * b) % FIELD_P
    e >>= 1n
  }
  return result
}

const modInvP = (a: bigint): bigint => modPowP(a, FIELD_P - 2n)

const leBytesToBigInt = (bytes: Uint8Array): bigint => {
  let acc = 0n
  for (let i = bytes.length - 1; i >= 0; i--) {
    acc = (acc << 8n) | BigInt(bytes[i]!)
  }
  return acc
}

const bigIntToLeBytes32 = (value: bigint): Uint8Array => {
  const out = new Uint8Array(32)
  let v = value
  for (let i = 0; i < 32; i++) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

const ctSelectBigInt = (swapBit: bigint, a: bigint, b: bigint): readonly [bigint, bigint] => {
  const mask = swapBit === 1n ? -1n : 0n
  const diff = mask & (a ^ b)
  return [a ^ diff, b ^ diff]
}

// ---------------------------------------------------------------------------
// RFC 7748 X25519
// ---------------------------------------------------------------------------

export const x25519Scalarmult = (scalar32: Uint8Array, uBytes32: Uint8Array): Uint8Array => {
  if (scalar32.length !== 32 || uBytes32.length !== 32) {
    throw new RangeError("X25519 requires 32-byte scalar and 32-byte coordinate")
  }
  const sc = new Uint8Array(scalar32)
  sc[0] = sc[0]! & 248
  sc[31] = (sc[31]! & 127) | 64

  const uMasked = new Uint8Array(uBytes32)
  uMasked[31] = uMasked[31]! & 0x7f
  const x1 = modP(leBytesToBigInt(uMasked))

  try {
    let x2 = 1n
    let z2 = 0n
    let x3 = x1
    let z3 = 1n
    let swap = 0n

    for (let t = 254; t >= 0; t--) {
      const kt = BigInt((sc[t >>> 3]! >>> (t & 7)) & 1)
      swap ^= kt
      ;[x2, x3] = ctSelectBigInt(swap, x2, x3)
      ;[z2, z3] = ctSelectBigInt(swap, z2, z3)
      swap = kt

      const a = modP(x2 + z2)
      const aa = modP(a * a)
      const b = modP(x2 - z2)
      const bb = modP(b * b)
      const e = modP(aa - bb)
      const c = modP(x3 + z3)
      const d = modP(x3 - z3)
      const da = modP(d * a)
      const cb = modP(c * b)
      const sum = modP(da + cb)
      const diff = modP(da - cb)
      x3 = modP(sum * sum)
      z3 = modP(x1 * modP(diff * diff))
      x2 = modP(aa * bb)
      z2 = modP(e * modP(aa + modP(X25519_A24 * e)))
    }

    ;[x2, x3] = ctSelectBigInt(swap, x2, x3)
    ;[z2, z3] = ctSelectBigInt(swap, z2, z3)
    const res = modP(x2 * modInvP(z2))
    return bigIntToLeBytes32(res)
  } finally {
    zeroizeBytes(sc)
  }
}

const X25519_BASEPOINT = (() => {
  const b = new Uint8Array(32)
  b[0] = 9
  return b
})()

export const x25519PublicFromSecret = (secret32: Uint8Array): Uint8Array =>
  x25519Scalarmult(secret32, X25519_BASEPOINT)

export const x25519Ecdh = (secret32: Uint8Array, peerPublic32: Uint8Array): Uint8Array => {
  const shared = x25519Scalarmult(secret32, peerPublic32)
  const zero = new Uint8Array(32)
  if (constantTimeEqual(shared, zero)) {
    zeroizeBytes(shared)
    throw new Error("X25519 rejected low-order peer public key (all-zero shared secret)")
  }
  return shared
}

// ---------------------------------------------------------------------------
// RFC 8032 Ed25519 (Extended Twisted Edwards Coordinates)
// ---------------------------------------------------------------------------

interface EdPoint {
  readonly x: bigint
  readonly y: bigint
  readonly z: bigint
  readonly t: bigint
}

const ED_D = modP(-121665n * modInvP(121666n))
const ED_2D = modP(2n * ED_D)
const ED_SQRTM1 = modPowP(2n, (FIELD_P - 1n) / 4n)
const ED_ROOT_EXP = (FIELD_P - 5n) / 8n

const ED_IDENTITY: EdPoint = { x: 0n, y: 1n, z: 1n, t: 0n }

const edNegate = (p: EdPoint): EdPoint => ({
  x: modP(-p.x),
  y: p.y,
  z: p.z,
  t: modP(-p.t)
})

const edAdd = (p: EdPoint, q: EdPoint): EdPoint => {
  const a = modP(modP(p.y - p.x) * modP(q.y - q.x))
  const b = modP(modP(p.y + p.x) * modP(q.y + q.x))
  const c = modP(modP(p.t * ED_2D) * q.t)
  const d = modP(p.z * modP(q.z + q.z))
  const e = modP(b - a)
  const f = modP(d - c)
  const g = modP(d + c)
  const h = modP(b + a)
  return {
    x: modP(e * f),
    y: modP(g * h),
    z: modP(f * g),
    t: modP(e * h)
  }
}

const edIsIdentity = (p: EdPoint): boolean => p.x === 0n && p.y === p.z

const edIsSmallOrder = (p: EdPoint): boolean => {
  let r = edAdd(p, p)
  r = edAdd(r, r)
  r = edAdd(r, r)
  return edIsIdentity(r)
}

const edEncode = (p: EdPoint): Uint8Array => {
  const zInv = modInvP(p.z)
  const x = modP(p.x * zInv)
  const y = modP(p.y * zInv)
  const out = bigIntToLeBytes32(y)
  out[31] = out[31]! | (Number(x & 1n) << 7)
  return out
}

const edDecode = (bytes32: Uint8Array): EdPoint | null => {
  if (bytes32.length !== 32) return null
  const sign = BigInt((bytes32[31]! >>> 7) & 1)
  const yBytes = new Uint8Array(bytes32)
  yBytes[31] = yBytes[31]! & 0x7f
  const y = leBytesToBigInt(yBytes)
  if (y >= FIELD_P) return null

  const y2 = modP(y * y)
  const u = modP(y2 - 1n)
  const v = modP(modP(ED_D * y2) + 1n)
  const v2 = modP(v * v)
  const v3 = modP(v2 * v)
  const v7 = modP(v3 * modP(v2 * v2))
  const uv3 = modP(u * v3)
  let x = modP(uv3 * modPowP(modP(u * v7), ED_ROOT_EXP))

  const vx2 = modP(v * modP(x * x))
  if (vx2 !== u) {
    if (vx2 !== modP(-u)) return null
    x = modP(x * ED_SQRTM1)
  }
  if (x === 0n && sign === 1n) return null
  if ((x & 1n) !== sign) {
    x = modP(-x)
  }
  return { x, y, z: 1n, t: modP(x * y) }
}

const ED_BASEPOINT: EdPoint = (() => {
  const bBytes = new Uint8Array(32)
  bBytes[0] = 0x58
  bBytes.fill(0x66, 1, 32)
  const decoded = edDecode(bBytes)
  if (!decoded) {
    throw new Error("Failed to decode Ed25519 canonical base point")
  }
  return decoded
})()

const edScalarMult = (scalar: bigint, base: EdPoint): EdPoint => {
  let acc = ED_IDENTITY
  let cur = base
  let k = scalar
  for (let bit = 0; bit < 255; bit++) {
    if ((k & 1n) === 1n) {
      acc = edAdd(acc, cur)
    }
    cur = edAdd(cur, cur)
    k >>= 1n
  }
  return acc
}

const edExpandSecret = (
  seed32: Uint8Array
): { readonly scalar: bigint; readonly prefix: Uint8Array; readonly publicKey: Uint8Array } => {
  if (seed32.length !== 32) {
    throw new RangeError(`Ed25519 secret seed must be 32 bytes (got ${seed32.length})`)
  }
  const h = sha512Bytes(seed32)
  const sBytes = h.slice(0, 32)
  sBytes[0] = sBytes[0]! & 248
  sBytes[31] = (sBytes[31]! & 127) | 64
  const scalar = leBytesToBigInt(sBytes)
  const prefix = h.slice(32, 64)
  zeroizeBytes(sBytes)
  zeroizeBytes(h)
  const publicKey = edEncode(edScalarMult(scalar, ED_BASEPOINT))
  return { scalar, prefix, publicKey }
}

export const ed25519PublicFromSecret = (seed32: Uint8Array): Uint8Array => {
  const expanded = edExpandSecret(seed32)
  zeroizeBytes(expanded.prefix)
  return expanded.publicKey
}

export const ed25519Sign = (seed32: Uint8Array, message: Uint8Array): Uint8Array => {
  const { scalar, prefix, publicKey } = edExpandSecret(seed32)
  try {
    const rHash = sha512Bytes(prefix, message)
    const r = modL(leBytesToBigInt(rHash))
    zeroizeBytes(rHash)
    const rBytes = edEncode(edScalarMult(r, ED_BASEPOINT))
    const kHash = sha512Bytes(rBytes, publicKey, message)
    const k = modL(leBytesToBigInt(kHash))
    zeroizeBytes(kHash)
    const s = modL(r + k * scalar)
    const sBytes = bigIntToLeBytes32(s)
    const sig = new Uint8Array(64)
    sig.set(rBytes, 0)
    sig.set(sBytes, 32)
    return sig
  } finally {
    zeroizeBytes(prefix)
  }
}

export const ed25519Verify = (
  signature64: Uint8Array,
  message: Uint8Array,
  publicKey32: Uint8Array
): boolean => {
  if (signature64.length !== 64 || publicKey32.length !== 32) return false
  const aPoint = edDecode(publicKey32)
  if (!aPoint || edIsSmallOrder(aPoint)) return false

  const rBytes = signature64.subarray(0, 32)
  const s = leBytesToBigInt(signature64.subarray(32, 64))
  if (s >= ED_L) return false

  const kHash = sha512Bytes(rBytes, publicKey32, message)
  const k = modL(leBytesToBigInt(kHash))
  const sb = edScalarMult(s, ED_BASEPOINT)
  const minusKa = edScalarMult(k, edNegate(aPoint))
  const q = edAdd(sb, minusKa)
  if (edIsSmallOrder(q)) return false
  const encodedQ = edEncode(q)
  return constantTimeEqual(encodedQ, rBytes)
}
