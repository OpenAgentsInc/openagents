import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  randomBytes32,
  sha256Bytes,
  utf8Encode
} from "./sha256.ts"

/**
 * Pure BIP-340 Schnorr signing & verification over secp256k1, Bech32 (`npub1...`)
 * encoding/decoding (BIP-173), and Nostr NIP-01 event ID / signature primitives.
 *
 * Strictly browser + Node safe (uses shared FIPS 180-4 SHA-256 & WebCrypto CSPRNG).
 * Strictly zero micropayment / X402 / Lightning primitives.
 */

// secp256k1 domain parameters
const SECP256K1_P =
  0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn
const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const SECP256K1_GX =
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n
const SECP256K1_GY =
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n
// (p + 1) / 4 for modular square root mod p (since p ≡ 3 mod 4)
const SECP256K1_SQRT_EXP = (SECP256K1_P + 1n) >> 2n

interface JacobianPoint {
  readonly x: bigint
  readonly y: bigint
  readonly z: bigint
}

interface AffinePoint {
  readonly x: bigint
  readonly y: bigint
}

const JACOBIAN_INF: JacobianPoint = { x: 0n, y: 1n, z: 0n }
const JACOBIAN_G: JacobianPoint = { x: SECP256K1_GX, y: SECP256K1_GY, z: 1n }

const HEX_64_RE = /^[0-9a-f]{64}$/
const HEX_128_RE = /^[0-9a-f]{128}$/

const mod = (a: bigint, m: bigint): bigint => {
  const r = a % m
  return r >= 0n ? r : r + m
}

const modPow = (base: bigint, exp: bigint, m: bigint): bigint => {
  let result = 1n
  let b = mod(base, m)
  let e = exp
  while (e > 0n) {
    if ((e & 1n) === 1n) {
      result = (result * b) % m
    }
    b = (b * b) % m
    e >>= 1n
  }
  return result
}

const modInv = (a: bigint, m: bigint): bigint => {
  const x = mod(a, m)
  if (x === 0n) {
    throw new Error("Modular inverse of zero does not exist")
  }
  // Extended Euclidean Algorithm (faster than Fermat exponentiation)
  let lm = 1n
  let hm = 0n
  let low = x
  let high = m
  while (low > 1n) {
    const r = high / low
    const nm = hm - lm * r
    const nw = high - low * r
    hm = lm
    lm = nm
    high = low
    low = nw
  }
  return mod(lm, m)
}

const pointDouble = (p: JacobianPoint): JacobianPoint => {
  if (p.z === 0n || p.y === 0n) return JACOBIAN_INF
  const { x: x1, y: y1, z: z1 } = p
  const y1Sq = mod(y1 * y1, SECP256K1_P)
  const s = mod(4n * x1 * y1Sq, SECP256K1_P)
  const m = mod(3n * x1 * x1, SECP256K1_P)
  const x3 = mod(m * m - 2n * s, SECP256K1_P)
  const y1Fourth = mod(y1Sq * y1Sq, SECP256K1_P)
  const y3 = mod(m * (s - x3) - 8n * y1Fourth, SECP256K1_P)
  const z3 = mod(2n * y1 * z1, SECP256K1_P)
  return { x: x3, y: y3, z: z3 }
}

const pointAdd = (p1: JacobianPoint, p2: JacobianPoint): JacobianPoint => {
  if (p1.z === 0n) return p2
  if (p2.z === 0n) return p1

  const z1Sq = mod(p1.z * p1.z, SECP256K1_P)
  const z2Sq = mod(p2.z * p2.z, SECP256K1_P)
  const u1 = mod(p1.x * z2Sq, SECP256K1_P)
  const u2 = mod(p2.x * z1Sq, SECP256K1_P)
  const s1 = mod(p1.y * p2.z * z2Sq, SECP256K1_P)
  const s2 = mod(p2.y * p1.z * z1Sq, SECP256K1_P)

  if (u1 === u2) {
    if (s1 !== s2) return JACOBIAN_INF
    return pointDouble(p1)
  }

  const h = mod(u2 - u1, SECP256K1_P)
  const r = mod(s2 - s1, SECP256K1_P)
  const hSq = mod(h * h, SECP256K1_P)
  const hCu = mod(h * hSq, SECP256K1_P)
  const u1hSq = mod(u1 * hSq, SECP256K1_P)

  const x3 = mod(r * r - hCu - 2n * u1hSq, SECP256K1_P)
  const y3 = mod(r * (u1hSq - x3) - s1 * hCu, SECP256K1_P)
  const z3 = mod(h * p1.z * p2.z, SECP256K1_P)
  return { x: x3, y: y3, z: z3 }
}

const pointMul = (point: JacobianPoint, scalar: bigint): JacobianPoint => {
  const k = mod(scalar, SECP256K1_N)
  if (k === 0n || point.z === 0n) return JACOBIAN_INF
  let acc = JACOBIAN_INF
  let addend = point
  let cur = k
  while (cur > 0n) {
    if ((cur & 1n) === 1n) {
      acc = pointAdd(acc, addend)
    }
    addend = pointDouble(addend)
    cur >>= 1n
  }
  return acc
}

const toAffine = (p: JacobianPoint): AffinePoint | null => {
  if (p.z === 0n) return null
  const zInv = modInv(p.z, SECP256K1_P)
  const zInvSq = mod(zInv * zInv, SECP256K1_P)
  const zInvCu = mod(zInvSq * zInv, SECP256K1_P)
  return {
    x: mod(p.x * zInvSq, SECP256K1_P),
    y: mod(p.y * zInvCu, SECP256K1_P)
  }
}

const hasEvenY = (p: AffinePoint): boolean => (p.y & 1n) === 0n

const liftX = (x: bigint): AffinePoint | null => {
  if (x < 0n || x >= SECP256K1_P) return null
  const c = mod(modPow(x, 3n, SECP256K1_P) + 7n, SECP256K1_P)
  const y = modPow(c, SECP256K1_SQRT_EXP, SECP256K1_P)
  if (mod(y * y, SECP256K1_P) !== c) return null
  return { x, y: (y & 1n) === 0n ? y : SECP256K1_P - y }
}

const bigintToBytes32 = (n: bigint): Uint8Array => {
  const hex = n.toString(16).padStart(64, "0")
  return hexToBytes(hex)
}

const bytesToBigint = (bytes: Uint8Array): bigint => {
  if (bytes.length === 0) return 0n
  return BigInt(`0x${bytesToHex(bytes)}`)
}

const TAG_HASH_CACHE = new Map<string, Uint8Array>()

export const bip340TaggedHash = (
  tag: string,
  ...messages: ReadonlyArray<Uint8Array>
): Uint8Array => {
  let tagHash = TAG_HASH_CACHE.get(tag)
  if (!tagHash) {
    tagHash = sha256Bytes(utf8Encode(tag))
    TAG_HASH_CACHE.set(tag, tagHash)
  }
  return sha256Bytes(tagHash, tagHash, ...messages)
}

export const isValidHex32 = (value: string): boolean => HEX_64_RE.test(value)
export const isValidHex64 = (value: string): boolean => HEX_128_RE.test(value)

/**
 * Derives the 32-byte x-only BIP-340 public key (64 lowercase hex chars)
 * from a 32-byte secp256k1 private key.
 */
export const getPublicKeyHex = (privateKeyHex: string): string => {
  const clean = privateKeyHex.trim().toLowerCase()
  if (!HEX_64_RE.test(clean)) {
    throw new Error("Invalid secp256k1 private key: expected 64 lowercase hex characters.")
  }
  const d = BigInt(`0x${clean}`)
  if (d <= 0n || d >= SECP256K1_N) {
    throw new Error("Invalid secp256k1 private key scalar range.")
  }
  const pub = toAffine(pointMul(JACOBIAN_G, d))
  if (!pub) {
    throw new Error("Failed to derive secp256k1 public key.")
  }
  return bytesToHex(bigintToBytes32(pub.x))
}

/**
 * Computes the 32-byte x-coordinate of the secp256k1 ECDH shared point
 * `privateKey * lift_x(peerPubkeyX32)` (NIP-44 v2 §3.1).
 *
 * Pure BigInt implementation — works identically in Node.js, Bun (where
 * `crypto.createECDH("secp256k1")` throws), and browsers.
 */
export const deriveSecp256k1SharedX = (
  privateKeyHex: string,
  peerPubkeyX32Hex: string
): Uint8Array => {
  const cleanPriv = privateKeyHex.trim().toLowerCase()
  const cleanPeer = peerPubkeyX32Hex.trim().toLowerCase()
  if (!HEX_64_RE.test(cleanPriv)) {
    throw new Error("Invalid secp256k1 private key: expected 64 lowercase hex characters.")
  }
  if (!HEX_64_RE.test(cleanPeer)) {
    throw new Error("Invalid secp256k1 peer x-only public key: expected 64 lowercase hex characters.")
  }
  const d = BigInt(`0x${cleanPriv}`)
  if (d <= 0n || d >= SECP256K1_N) {
    throw new Error("Invalid secp256k1 private key scalar range.")
  }
  const peer = liftX(BigInt(`0x${cleanPeer}`))
  if (!peer) {
    throw new Error("Invalid secp256k1 peer x-only public key: not on curve.")
  }
  const shared = toAffine(pointMul({ x: peer.x, y: peer.y, z: 1n }, d))
  if (!shared) {
    throw new Error("Failed to compute secp256k1 ECDH shared secret.")
  }
  return bigintToBytes32(shared.x)
}

/**
 * Signs a 32-byte message digest (64 hex chars) using BIP-340 Schnorr over secp256k1.
 * Returns a 64-byte signature encoded as 128 lowercase hex chars.
 */
export const signSchnorr = (
  msg32Hex: string,
  privateKeyHex: string,
  auxRand32?: Uint8Array
): string => {
  const cleanMsg = msg32Hex.trim().toLowerCase()
  const cleanPriv = privateKeyHex.trim().toLowerCase()
  if (!HEX_64_RE.test(cleanMsg)) {
    throw new Error("BIP-340 message digest must be 64 lowercase hex characters (32 bytes).")
  }
  if (!HEX_64_RE.test(cleanPriv)) {
    throw new Error("BIP-340 private key must be 64 lowercase hex characters (32 bytes).")
  }
  const dPrime = BigInt(`0x${cleanPriv}`)
  if (dPrime <= 0n || dPrime >= SECP256K1_N) {
    throw new Error("BIP-340 private key out of range.")
  }
  const P = toAffine(pointMul(JACOBIAN_G, dPrime))
  if (!P) {
    throw new Error("BIP-340 public key derivation failed.")
  }
  const d = hasEvenY(P) ? dPrime : SECP256K1_N - dPrime
  const aux = auxRand32 !== undefined ? new Uint8Array(auxRand32) : randomBytes32()
  if (aux.length !== 32) {
    throw new Error("BIP-340 auxRand32 must be exactly 32 bytes.")
  }

  const msgBytes = hexToBytes(cleanMsg)
  const pxBytes = bigintToBytes32(P.x)
  const dBytes = bigintToBytes32(d)
  const auxHash = bip340TaggedHash("BIP0340/aux", aux)
  const t = new Uint8Array(32)
  for (let i = 0; i < 32; i++) {
    t[i] = dBytes[i]! ^ auxHash[i]!
  }

  const rand = bip340TaggedHash("BIP0340/nonce", t, pxBytes, msgBytes)
  const kPrime = mod(bytesToBigint(rand), SECP256K1_N)
  if (kPrime === 0n) {
    throw new Error("BIP-340 nonce generation produced zero scalar.")
  }

  const R = toAffine(pointMul(JACOBIAN_G, kPrime))
  if (!R) {
    throw new Error("BIP-340 nonce point derivation failed.")
  }
  const k = hasEvenY(R) ? kPrime : SECP256K1_N - kPrime
  const rxBytes = bigintToBytes32(R.x)
  const eHash = bip340TaggedHash("BIP0340/challenge", rxBytes, pxBytes, msgBytes)
  const e = mod(bytesToBigint(eHash), SECP256K1_N)
  const s = mod(k + e * d, SECP256K1_N)
  return bytesToHex(concatBytes(rxBytes, bigintToBytes32(s)))
}

/**
 * Strictly verifies a 64-byte BIP-340 Schnorr signature (128 hex chars)
 * over a 32-byte message digest (64 hex chars) and 32-byte x-only pubkey (64 hex chars).
 */
export const verifySchnorr = (
  sigHex: string,
  msg32Hex: string,
  pubkeyHex: string
): boolean => {
  if (
    typeof sigHex !== "string" ||
    typeof msg32Hex !== "string" ||
    typeof pubkeyHex !== "string"
  ) {
    return false
  }
  const cleanSig = sigHex.trim().toLowerCase()
  const cleanMsg = msg32Hex.trim().toLowerCase()
  const cleanPub = pubkeyHex.trim().toLowerCase()
  if (!HEX_128_RE.test(cleanSig) || !HEX_64_RE.test(cleanMsg) || !HEX_64_RE.test(cleanPub)) {
    return false
  }

  const px = BigInt(`0x${cleanPub}`)
  const P = liftX(px)
  if (!P) return false

  const r = BigInt(`0x${cleanSig.slice(0, 64)}`)
  const s = BigInt(`0x${cleanSig.slice(64, 128)}`)
  if (r >= SECP256K1_P || s >= SECP256K1_N) return false

  const rxBytes = hexToBytes(cleanSig.slice(0, 64))
  const pxBytes = hexToBytes(cleanPub)
  const msgBytes = hexToBytes(cleanMsg)
  const eHash = bip340TaggedHash("BIP0340/challenge", rxBytes, pxBytes, msgBytes)
  const e = mod(bytesToBigint(eHash), SECP256K1_N)

  const sG = pointMul(JACOBIAN_G, s)
  const negEP = pointMul({ x: P.x, y: P.y, z: 1n }, mod(SECP256K1_N - e, SECP256K1_N))
  const R = toAffine(pointAdd(sG, negEP))
  if (!R) return false
  if (!hasEvenY(R)) return false
  return R.x === r
}

// ---- Bech32 (BIP-173) `npub1...` Encode / Decode ----

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
const BECH32_CHARSET_REV: ReadonlyMap<string, number> = new Map(
  BECH32_CHARSET.split("").map((ch, idx) => [ch, idx])
)
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const

const bech32Polymod = (values: ReadonlyArray<number>): number => {
  let chk = 1
  for (const v of values) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) {
      if (((top >>> i) & 1) !== 0) {
        chk ^= BECH32_GENERATORS[i]!
      }
    }
  }
  return chk
}

const bech32HrpExpand = (hrp: string): Array<number> => {
  const out: Array<number> = []
  for (let i = 0; i < hrp.length; i++) {
    out.push(hrp.charCodeAt(i) >>> 5)
  }
  out.push(0)
  for (let i = 0; i < hrp.length; i++) {
    out.push(hrp.charCodeAt(i) & 31)
  }
  return out
}

const convertBits = (
  data: ReadonlyArray<number> | Uint8Array,
  fromBits: number,
  toBits: number,
  pad: boolean
): Array<number> | null => {
  let acc = 0
  let bits = 0
  const ret: Array<number> = []
  const maxv = (1 << toBits) - 1
  for (const value of data) {
    if (value < 0 || value >>> fromBits !== 0) return null
    acc = (acc << fromBits) | value
    bits += fromBits
    while (bits >= toBits) {
      bits -= toBits
      ret.push((acc >>> bits) & maxv)
    }
  }
  if (pad) {
    if (bits > 0) {
      ret.push((acc << (toBits - bits)) & maxv)
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    return null
  }
  return ret
}

export const encodeBech32 = (hrp: string, bytes: Uint8Array): string => {
  const cleanHrp = hrp.trim().toLowerCase()
  const words = convertBits(bytes, 8, 5, true)
  if (!words) {
    throw new Error(`Failed to convert bytes to Bech32 5-bit words for "${cleanHrp}".`)
  }
  const polymod = bech32Polymod([...bech32HrpExpand(cleanHrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1
  const checksum: Array<number> = []
  for (let i = 0; i < 6; i++) {
    checksum.push((polymod >>> (5 * (5 - i))) & 31)
  }
  const encoded = [...words, ...checksum].map((w) => BECH32_CHARSET[w]!).join("")
  return `${cleanHrp}1${encoded}`
}

export const decodeBech32 = (
  bech: string
): { readonly hrp: string; readonly bytes: Uint8Array } | null => {
  if (typeof bech !== "string") return null
  const trimmed = bech.trim()
  if (trimmed.length < 8 || trimmed.length > 1000) return null
  // BIP-173 forbids mixed case
  const hasLower = trimmed !== trimmed.toUpperCase()
  const hasUpper = trimmed !== trimmed.toLowerCase()
  if (hasLower && hasUpper) return null

  const lower = trimmed.toLowerCase()
  const sep = lower.lastIndexOf("1")
  if (sep < 1 || sep + 7 > lower.length) return null
  const hrp = lower.slice(0, sep)
  const dataPart = lower.slice(sep + 1)
  const words: Array<number> = []
  for (let i = 0; i < dataPart.length; i++) {
    const val = BECH32_CHARSET_REV.get(dataPart[i]!)
    if (val === undefined) return null
    words.push(val)
  }
  if (bech32Polymod([...bech32HrpExpand(hrp), ...words]) !== 1) return null
  const payloadWords = words.slice(0, -6)
  const bytes = convertBits(payloadWords, 5, 8, false)
  if (!bytes) return null
  return { hrp, bytes: Uint8Array.from(bytes) }
}

export const pubkeyHexToNpub = (pubkeyHex: string): string => {
  const clean = pubkeyHex.trim().toLowerCase()
  if (!HEX_64_RE.test(clean)) {
    throw new Error("pubkeyHex must be 64 lowercase hex characters.")
  }
  return encodeBech32("npub", hexToBytes(clean))
}

export const npubToPubkeyHex = (npub: string): string | null => {
  const decoded = decodeBech32(npub)
  if (!decoded || decoded.hrp !== "npub" || decoded.bytes.length !== 32) return null
  return bytesToHex(decoded.bytes)
}

export interface GeneratedNostrKeypair {
  readonly privateKeyHex: string
  readonly pubkeyHex: string
  readonly npub: string
}

export const generateNostrKeypair = (): GeneratedNostrKeypair => {
  for (let attempt = 0; attempt < 16; attempt++) {
    const privBytes = randomBytes32()
    const d = bytesToBigint(privBytes)
    if (d > 0n && d < SECP256K1_N) {
      const privateKeyHex = bytesToHex(privBytes)
      const pubkeyHex = getPublicKeyHex(privateKeyHex)
      return {
        privateKeyHex,
        pubkeyHex,
        npub: pubkeyHexToNpub(pubkeyHex)
      }
    }
  }
  throw new Error("Failed to generate secp256k1 private key within curve order.")
}

// ---- Nostr NIP-01 Event ID, Signing & Verification ----

export interface UnsignedNostrEvent {
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: ReadonlyArray<ReadonlyArray<string>>
  readonly content: string
}

export interface SignedNostrEvent extends UnsignedNostrEvent {
  readonly id: string
  readonly sig: string
}

/**
 * Computes the canonical Nostr NIP-01 event ID:
 * `sha256(JSON.stringify([0, pubkey, created_at, kind, tags, content]))`.
 */
export const computeNostrEventId = (event: UnsignedNostrEvent): string => {
  const serialized = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content
  ])
  return bytesToHex(sha256Bytes(utf8Encode(serialized)))
}

export const signNostrEvent = (
  event: Omit<UnsignedNostrEvent, "pubkey"> & { readonly pubkey?: string | undefined },
  privateKeyHex: string,
  auxRand32?: Uint8Array
): SignedNostrEvent => {
  const pubkey = event.pubkey?.trim().toLowerCase() || getPublicKeyHex(privateKeyHex)
  const expectedPubkey = getPublicKeyHex(privateKeyHex)
  if (pubkey !== expectedPubkey) {
    throw new Error("Provided event.pubkey does not match derived private key pubkey.")
  }
  const unsigned: UnsignedNostrEvent = {
    pubkey,
    created_at: Math.floor(event.created_at),
    kind: Math.floor(event.kind),
    tags: event.tags.map((t) => [...t]),
    content: event.content
  }
  const id = computeNostrEventId(unsigned)
  const sig = signSchnorr(id, privateKeyHex, auxRand32)
  return { ...unsigned, id, sig }
}

export type VerifyNostrEventResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string }

export const verifyNostrEvent = (event: unknown): VerifyNostrEventResult => {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return { ok: false, reason: "Nostr event must be a JSON object." }
  }
  const rec = event as Record<string, unknown>
  const id = rec["id"]
  const pubkey = rec["pubkey"]
  const sig = rec["sig"]
  const kind = rec["kind"]
  const createdAt = rec["created_at"]
  const tags = rec["tags"]
  const content = rec["content"]

  if (typeof id !== "string" || !HEX_64_RE.test(id)) {
    return { ok: false, reason: "Invalid Nostr event id (expected 64 lowercase hex)." }
  }
  if (typeof pubkey !== "string" || !HEX_64_RE.test(pubkey)) {
    return { ok: false, reason: "Invalid Nostr event pubkey (expected 64 lowercase hex)." }
  }
  if (typeof sig !== "string" || !HEX_128_RE.test(sig)) {
    return { ok: false, reason: "Invalid Nostr event signature (expected 128 lowercase hex)." }
  }
  if (typeof kind !== "number" || !Number.isInteger(kind) || kind < 0) {
    return { ok: false, reason: "Invalid Nostr event kind." }
  }
  if (typeof createdAt !== "number" || !Number.isInteger(createdAt) || createdAt < 0) {
    return { ok: false, reason: "Invalid Nostr event created_at timestamp." }
  }
  if (typeof content !== "string") {
    return { ok: false, reason: "Invalid Nostr event content (expected string)." }
  }
  if (
    !Array.isArray(tags) ||
    !tags.every(
      (tag) => Array.isArray(tag) && tag.every((entry) => typeof entry === "string")
    )
  ) {
    return { ok: false, reason: "Invalid Nostr event tags (expected string[][])." }
  }

  const computedId = computeNostrEventId({
    pubkey,
    created_at: createdAt,
    kind,
    tags: tags as ReadonlyArray<ReadonlyArray<string>>,
    content
  })
  if (computedId !== id) {
    return { ok: false, reason: "Nostr event id does not match canonical SHA-256 event hash." }
  }

  if (!verifySchnorr(sig, id, pubkey)) {
    return { ok: false, reason: "Invalid BIP-340 Schnorr signature." }
  }

  return { ok: true }
}
