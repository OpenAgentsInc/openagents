/**
 * Stage 6 (`PLG-06`, `#14933`) — `NIP-MKT v1` (`kind:3188`) Private NIP-44 v2 Commercial
 * Negotiation, `NIP-DS v2` Atomic `pay-to-decrypt` Delivery & Public `NIP-90` Freeze Guard.
 *
 * Enforces (`SPEC.md` §2.7 & `protocols/proto/nostr/nip-mkt-v1.json`):
 *   1. Deterministic refusal of frozen public `NIP-90` (`kind:5000..7000`) commercial job events.
 *   2. Real secp256k1 x-only ECDH + HKDF-SHA256 + ChaCha20-Poly1305 + HMAC-SHA256 NIP-44 v2
 *      authenticated encryption with power-of-2 length-hiding padding.
 *   3. Real `NIP-DS v2` atomic `pay-to-decrypt` (`keyDerivation: "hkdf-sha256-preimage"`):
 *      - Pre-payment `ciphertextDigest` verification (`0` spend on tampered ciphertext)
 *      - Cryptographic swap guarantee (`SHA-256(preimage) === paymentHash` unlocks HKDF-SHA256 AEAD key)
 *   4. Monotonic `seq` + `prevRecordDigest` hash-chained session ledger wrapped in BIP-340 signed
 *      Nostr `kind:3188` events (`envelopeTag: "oa:artifact:v1"`).
 */
import crypto from "node:crypto"
import {
  getPublicKeyHex,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  NIP_MKT_ARTIFACT_TAG,
  NIP_MKT_ENVELOPE_KIND,
  NIP_MKT_V1_SCHEMA,
  PluginWireValidationError,
  assertNotFrozenPublicNip90Kind,
  canonicalizeJcs,
  decodeNipMktEnvelopeV1Jcs,
  encodeNipMktEnvelopeV1Jcs,
  isNonZeroLowerHex64,
  isSafeNonNegativeInt,
  isSafePositiveInt,
  isValidPluginId,
  sha256HexJcs,
  validateNipMktEnvelopeV1,
  type NipMktEnvelopeV1,
  type NipMktPayToDecrypt,
  type NipMktRecordType
} from "@openagentsinc/shared/plugin-vnext.ts"
import { bytesToHex, hexToBytes, sha256Bytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

// secp256k1 field & curve order constants for NIP-44 x-only ECDH
const SECP256K1_P =
  0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn
const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const SECP256K1_GX =
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n
const SECP256K1_GY =
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n
const SECP256K1_SQRT_EXP = (SECP256K1_P + 1n) >> 2n

const NIP44_VERSION_V2 = 0x02
const NIP44_MIN_PLAIN_BYTES = 1
const NIP44_MAX_PLAIN_BYTES = 65_535

export class NipMktClearingError extends Schema.TaggedError<NipMktClearingError>()(
  "NipMktClearingError",
  {
    code: Schema.Literals([
      "public_nip90_frozen",
      "invalid_secp256k1_key",
      "nip44_plaintext_bounds",
      "nip44_decryption_failed",
      "pay_to_decrypt_digest_mismatch",
      "pay_to_decrypt_preimage_mismatch",
      "pay_to_decrypt_unlock_failed",
      "invalid_nostr_signature",
      "session_sequence_violation"
    ]),
    message: Schema.String
  }
) {}

interface EcJacobian {
  readonly x: bigint
  readonly y: bigint
  readonly z: bigint
}

const EC_INF: EcJacobian = { x: 0n, y: 1n, z: 0n }
const EC_G: EcJacobian = { x: SECP256K1_GX, y: SECP256K1_GY, z: 1n }

function mod(a: bigint, m: bigint): bigint {
  const r = a % m
  return r >= 0n ? r : r + m
}

function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let res = 1n
  let b = mod(base, m)
  let e = exp
  while (e > 0n) {
    if ((e & 1n) === 1n) res = (res * b) % m
    b = (b * b) % m
    e >>= 1n
  }
  return res
}

function modInv(a: bigint, m: bigint): bigint {
  const x = mod(a, m)
  if (x === 0n) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "Zero scalar inverse does not exist on secp256k1."
    })
  }
  let lm = 1n
  let hm = 0n
  let low = x
  let high = m
  while (low > 1n) {
    const q = high / low
    const nm = hm - lm * q
    const nw = high - low * q
    hm = lm
    lm = nm
    high = low
    low = nw
  }
  return mod(lm, m)
}

function ecDouble(p: EcJacobian): EcJacobian {
  if (p.z === 0n || p.y === 0n) return EC_INF
  const ySq = mod(p.y * p.y, SECP256K1_P)
  const s = mod(4n * p.x * ySq, SECP256K1_P)
  const m = mod(3n * p.x * p.x, SECP256K1_P)
  const x3 = mod(m * m - 2n * s, SECP256K1_P)
  const y4 = mod(ySq * ySq, SECP256K1_P)
  const y3 = mod(m * (s - x3) - 8n * y4, SECP256K1_P)
  const z3 = mod(2n * p.y * p.z, SECP256K1_P)
  return { x: x3, y: y3, z: z3 }
}

function ecAdd(p1: EcJacobian, p2: EcJacobian): EcJacobian {
  if (p1.z === 0n) return p2
  if (p2.z === 0n) return p1
  const z1Sq = mod(p1.z * p1.z, SECP256K1_P)
  const z2Sq = mod(p2.z * p2.z, SECP256K1_P)
  const u1 = mod(p1.x * z2Sq, SECP256K1_P)
  const u2 = mod(p2.x * z1Sq, SECP256K1_P)
  const s1 = mod(p1.y * p2.z * z2Sq, SECP256K1_P)
  const s2 = mod(p2.y * p1.z * z1Sq, SECP256K1_P)
  if (u1 === u2) {
    return s1 !== s2 ? EC_INF : ecDouble(p1)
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

function ecMul(point: EcJacobian, scalar: bigint): EcJacobian {
  let k = mod(scalar, SECP256K1_N)
  if (k === 0n || point.z === 0n) return EC_INF
  let acc = EC_INF
  let addend = point
  while (k > 0n) {
    if ((k & 1n) === 1n) acc = ecAdd(acc, addend)
    addend = ecDouble(addend)
    k >>= 1n
  }
  return acc
}

function ecToAffine(p: EcJacobian): { readonly x: bigint; readonly y: bigint } | null {
  if (p.z === 0n) return null
  const zInv = modInv(p.z, SECP256K1_P)
  const zInvSq = mod(zInv * zInv, SECP256K1_P)
  const zInvCu = mod(zInvSq * zInv, SECP256K1_P)
  return {
    x: mod(p.x * zInvSq, SECP256K1_P),
    y: mod(p.y * zInvCu, SECP256K1_P)
  }
}

function liftEvenYPoint(xOnlyPubkeyHex: string): EcJacobian {
  const clean = xOnlyPubkeyHex.trim().toLowerCase()
  if (!isNonZeroLowerHex64(clean)) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "Invalid x-only secp256k1 public key (expected non-zero 64-hex)."
    })
  }
  const x = BigInt(`0x${clean}`)
  if (x <= 0n || x >= SECP256K1_P) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "x-only public key out of secp256k1 field bounds."
    })
  }
  const c = mod(modPow(x, 3n, SECP256K1_P) + 7n, SECP256K1_P)
  const yRoot = modPow(c, SECP256K1_SQRT_EXP, SECP256K1_P)
  if (mod(yRoot * yRoot, SECP256K1_P) !== c) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "x-only public key does not lie on secp256k1."
    })
  }
  const evenY = (yRoot & 1n) === 0n ? yRoot : SECP256K1_P - yRoot
  return { x, y: evenY, z: 1n }
}

/**
 * Computes symmetric NIP-44 secp256k1 ECDH shared secret `S_x` using BIP-340 even-Y scalar
 * normalization so `deriveNip44SharedX(privA, pubB) === deriveNip44SharedX(privB, pubA)` holds
 * identically for every valid keypair.
 */
export function deriveNip44SharedSecretBytes(
  privateKeyHex: string,
  peerXOnlyPubkeyHex: string
): Buffer {
  const cleanPriv = privateKeyHex.trim().toLowerCase()
  if (!isNonZeroLowerHex64(cleanPriv)) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "Invalid secp256k1 private key (expected non-zero 64-hex)."
    })
  }
  const dRaw = BigInt(`0x${cleanPriv}`)
  if (dRaw <= 0n || dRaw >= SECP256K1_N) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "secp256k1 private key scalar out of curve order."
    })
  }
  const ownPub = ecToAffine(ecMul(EC_G, dRaw))
  if (!ownPub) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "Failed to derive own secp256k1 public key."
    })
  }
  const normalizedScalar = (ownPub.y & 1n) === 0n ? dRaw : SECP256K1_N - dRaw
  const peerPoint = liftEvenYPoint(peerXOnlyPubkeyHex)
  const shared = ecToAffine(ecMul(peerPoint, normalizedScalar))
  if (!shared) {
    throw new NipMktClearingError({
      code: "invalid_secp256k1_key",
      message: "ECDH shared point resolved to infinity."
    })
  }
  return Buffer.from(shared.x.toString(16).padStart(64, "0"), "hex")
}

function hmacSha256(key: Uint8Array, data: Uint8Array): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest()
}

function hkdfExtractAndExpand(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  byteLength: number
): Buffer {
  const prk = hmacSha256(salt, ikm)
  const blocks: Array<Buffer> = []
  let prev: Buffer = Buffer.alloc(0)
  let total = 0
  let counter = 1
  while (total < byteLength) {
    const input = Buffer.concat([prev, Buffer.from(info), Buffer.from([counter])])
    prev = hmacSha256(prk, input)
    blocks.push(prev)
    total += prev.byteLength
    counter += 1
  }
  return Buffer.concat(blocks).subarray(0, byteLength)
}

export function deriveNip44ConversationKey(
  privateKeyHex: string,
  peerXOnlyPubkeyHex: string
): Buffer {
  const sharedX = deriveNip44SharedSecretBytes(privateKeyHex, peerXOnlyPubkeyHex)
  try {
    return hmacSha256(Buffer.from("nip44-v2", "utf8"), sharedX)
  } finally {
    sharedX.fill(0)
  }
}

export function calcNip44PaddedLength(unpaddedLen: number): number {
  if (unpaddedLen <= 32) return 32
  const nextPower = 1 << (Math.floor(Math.log2(unpaddedLen - 1)) + 1)
  const chunk = nextPower <= 256 ? 32 : nextPower / 8
  return chunk * Math.ceil(unpaddedLen / chunk)
}

function padNip44Plaintext(plaintextUtf8: string): Buffer {
  const raw = Buffer.from(plaintextUtf8, "utf8")
  if (raw.byteLength < NIP44_MIN_PLAIN_BYTES || raw.byteLength > NIP44_MAX_PLAIN_BYTES) {
    throw new NipMktClearingError({
      code: "nip44_plaintext_bounds",
      message: `NIP-44 v2 plaintext length (${raw.byteLength}) must be within 1..65535 bytes.`
    })
  }
  const paddedLen = calcNip44PaddedLength(raw.byteLength)
  const out = Buffer.alloc(2 + paddedLen, 0)
  out.writeUInt16BE(raw.byteLength, 0)
  raw.copy(out, 2)
  return out
}

function unpadNip44Plaintext(padded: Buffer): string {
  if (padded.byteLength < 34) {
    throw new NipMktClearingError({
      code: "nip44_decryption_failed",
      message: "NIP-44 v2 padded frame truncated."
    })
  }
  const unpaddedLen = padded.readUInt16BE(0)
  const expectedPaddedLen = calcNip44PaddedLength(unpaddedLen)
  if (
    unpaddedLen < NIP44_MIN_PLAIN_BYTES ||
    unpaddedLen > NIP44_MAX_PLAIN_BYTES ||
    padded.byteLength !== 2 + expectedPaddedLen
  ) {
    throw new NipMktClearingError({
      code: "nip44_decryption_failed",
      message: "NIP-44 v2 padding length validation failed."
    })
  }
  for (let i = 2 + unpaddedLen; i < padded.byteLength; i += 1) {
    if (padded[i] !== 0) {
      throw new NipMktClearingError({
        code: "nip44_decryption_failed",
        message: "NIP-44 v2 non-zero padding byte rejected."
      })
    }
  }
  return padded.subarray(2, 2 + unpaddedLen).toString("utf8")
}

/**
 * Encrypts UTF-8 plaintext using NIP-44 v2 (`version=0x02`, x-only ECDH + HKDF-SHA256 +
 * ChaCha20-Poly1305 + outer HMAC-SHA256 over `nonce || ciphertext || poly1305Tag`).
 */
export function encryptNip44V2Payload(
  plaintextUtf8: string,
  senderPrivateKeyHex: string,
  recipientPubkeyHex: string,
  nonce32Override?: Uint8Array | undefined
): string {
  const convKey = deriveNip44ConversationKey(senderPrivateKeyHex, recipientPubkeyHex)
  const nonce =
    nonce32Override && nonce32Override.byteLength === 32
      ? Buffer.from(nonce32Override)
      : crypto.randomBytes(32)
  const keys = hkdfExtractAndExpand(convKey, nonce, Buffer.from("nip44-v2-msg", "utf8"), 76)
  const chachaKey = keys.subarray(0, 32)
  const chachaNonce = keys.subarray(32, 44)
  const hmacKey = keys.subarray(44, 76)

  try {
    const padded = padNip44Plaintext(plaintextUtf8)
    const cipher = crypto.createCipheriv("chacha20-poly1305", chachaKey, chachaNonce, {
      authTagLength: 16
    })
    cipher.setAAD(nonce, { plaintextLength: padded.byteLength })
    const ciphertext = Buffer.concat([cipher.update(padded), cipher.final()])
    const polyTag = cipher.getAuthTag()
    const bodyForMac = Buffer.concat([nonce, ciphertext, polyTag])
    const mac = hmacSha256(hmacKey, bodyForMac)
    return Buffer.concat([Buffer.from([NIP44_VERSION_V2]), nonce, ciphertext, polyTag, mac]).toString(
      "base64"
    )
  } finally {
    convKey.fill(0)
    keys.fill(0)
  }
}

/**
 * Authenticates and decrypts a Base64 NIP-44 v2 ciphertext envelope.
 */
export function decryptNip44V2Payload(
  ciphertextBase64: string,
  recipientPrivateKeyHex: string,
  senderPubkeyHex: string
): string {
  let raw: Buffer
  try {
    raw = Buffer.from(ciphertextBase64.trim(), "base64")
  } catch {
    throw new NipMktClearingError({
      code: "nip44_decryption_failed",
      message: "Malformed Base64 in NIP-44 v2 ciphertext."
    })
  }
  // 1 (ver) + 32 (nonce) + >=34 (padded cipher) + 16 (polyTag) + 32 (mac) = >= 115 bytes
  if (raw.byteLength < 115 || raw[0] !== NIP44_VERSION_V2) {
    throw new NipMktClearingError({
      code: "nip44_decryption_failed",
      message: "Invalid NIP-44 v2 frame version or length."
    })
  }

  const nonce = raw.subarray(1, 33)
  const macStart = raw.byteLength - 32
  const polyStart = macStart - 16
  const ciphertext = raw.subarray(33, polyStart)
  const polyTag = raw.subarray(polyStart, macStart)
  const mac = raw.subarray(macStart)

  const convKey = deriveNip44ConversationKey(recipientPrivateKeyHex, senderPubkeyHex)
  const keys = hkdfExtractAndExpand(convKey, nonce, Buffer.from("nip44-v2-msg", "utf8"), 76)
  const chachaKey = keys.subarray(0, 32)
  const chachaNonce = keys.subarray(32, 44)
  const hmacKey = keys.subarray(44, 76)

  try {
    const expectedMac = hmacSha256(hmacKey, raw.subarray(1, macStart))
    if (expectedMac.byteLength !== mac.byteLength || !crypto.timingSafeEqual(expectedMac, mac)) {
      throw new NipMktClearingError({
        code: "nip44_decryption_failed",
        message: "NIP-44 v2 HMAC-SHA256 authentication failed."
      })
    }

    const decipher = crypto.createDecipheriv("chacha20-poly1305", chachaKey, chachaNonce, {
      authTagLength: 16
    })
    decipher.setAAD(nonce, { plaintextLength: ciphertext.byteLength })
    decipher.setAuthTag(polyTag)
    const padded = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return unpadNip44Plaintext(padded)
  } catch (err) {
    if (err instanceof NipMktClearingError) throw err
    throw new NipMktClearingError({
      code: "nip44_decryption_failed",
      message: "NIP-44 v2 AEAD decryption failed."
    })
  } finally {
    convKey.fill(0)
    keys.fill(0)
  }
}

// ---------------------------------------------------------------------------
// Public `NIP-90` (`kind:5000..7000`) Commercial Freeze Guard
// ---------------------------------------------------------------------------

/**
 * Deterministically rejects any unencrypted public `NIP-90` (`5000..7000`) DVM commercial job
 * event or envelope (`SPEC.md` §2.7).
 */
export function assertCommercialEventNotFrozenNip90(eventOrKind: unknown): void {
  if (typeof eventOrKind === "number") {
    assertNotFrozenPublicNip90Kind(eventOrKind)
    return
  }
  if (typeof eventOrKind === "object" && eventOrKind !== null && "kind" in eventOrKind) {
    const rawKind = (eventOrKind as { readonly kind?: unknown }).kind
    if (typeof rawKind === "number") {
      assertNotFrozenPublicNip90Kind(rawKind)
    }
  }
}

// ---------------------------------------------------------------------------
// `NIP-DS v2` Atomic `pay-to-decrypt` (`hkdf-sha256-preimage`)
// ---------------------------------------------------------------------------

export interface SealedPayToDecryptBundle {
  readonly payToDecrypt: NipMktPayToDecrypt
  readonly encryptedBundleBase64: string
  readonly paymentHash: string
}

function derivePayToDecryptKeyAndIv(input: {
  readonly preimageHex: string
  readonly pluginId: string
  readonly releaseDigest: string
  readonly sessionTagH: string
}): { readonly key: Buffer; readonly iv: Buffer; readonly aad: Buffer } {
  const preimageBytes = Buffer.from(input.preimageHex.trim().toLowerCase(), "hex")
  const salt = Buffer.from("openagents:nip-ds:v2:hkdf-sha256-preimage", "utf8")
  const info = Buffer.from(
    `${input.pluginId.toLowerCase()}|${input.releaseDigest.toLowerCase()}|${input.sessionTagH}`,
    "utf8"
  )
  const material = hkdfExtractAndExpand(salt, preimageBytes, info, 44)
  preimageBytes.fill(0)
  return {
    key: material.subarray(0, 32),
    iv: material.subarray(32, 44),
    aad: info
  }
}

/**
 * Encrypts a private capability/knowledge/trace bundle under `HKDF-SHA256(preimage)` so revealing
 * the Lightning/Spark `preimage` (`SHA-256(preimage) === paymentHash`) atomically unlocks decryption.
 */
export function sealPayToDecryptBundle(input: {
  readonly plaintextBundle: Uint8Array | string
  readonly preimageHex: string
  readonly pluginId: string
  readonly releaseDigest: string
  readonly sessionTagH: string
}): SealedPayToDecryptBundle {
  const cleanPreimage = input.preimageHex.trim().toLowerCase()
  if (!isNonZeroLowerHex64(cleanPreimage)) {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_preimage_mismatch",
      message: "pay-to-decrypt preimageHex must be a non-zero 64-hex string."
    })
  }
  const paymentHash = sha256Hex(hexToBytes(cleanPreimage))
  const { key, iv, aad } = derivePayToDecryptKeyAndIv({
    preimageHex: cleanPreimage,
    pluginId: input.pluginId,
    releaseDigest: input.releaseDigest,
    sessionTagH: input.sessionTagH
  })

  try {
    const plainBuf =
      typeof input.plaintextBundle === "string"
        ? Buffer.from(input.plaintextBundle, "utf8")
        : Buffer.from(input.plaintextBundle)
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
    cipher.setAAD(aad)
    const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()])
    const tag = cipher.getAuthTag()
    const combined = Buffer.concat([encrypted, tag])
    const ciphertextDigest = bytesToHex(sha256Bytes(combined))

    return {
      payToDecrypt: {
        ciphertextDigest,
        paymentHash,
        keyDerivation: "hkdf-sha256-preimage"
      },
      encryptedBundleBase64: combined.toString("base64"),
      paymentHash
    }
  } finally {
    key.fill(0)
    iv.fill(0)
  }
}

/**
 * Verifies `SHA-256(encryptedBundleBytes) === payToDecrypt.ciphertextDigest` BEFORE buyer payment.
 */
export function verifyPayToDecryptCommitment(
  payToDecrypt: NipMktPayToDecrypt,
  encryptedBundleBase64: string
): Uint8Array {
  let rawBytes: Buffer
  try {
    rawBytes = Buffer.from(encryptedBundleBase64.trim(), "base64")
  } catch {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_digest_mismatch",
      message: "Invalid Base64 in pay-to-decrypt bundle."
    })
  }
  if (rawBytes.byteLength < 16) {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_digest_mismatch",
      message: "pay-to-decrypt ciphertext shorter than 16-byte GCM authentication tag."
    })
  }
  const computedDigest = bytesToHex(sha256Bytes(rawBytes))
  if (computedDigest !== payToDecrypt.ciphertextDigest.trim().toLowerCase()) {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_digest_mismatch",
      message: `pay-to-decrypt ciphertextDigest mismatch: expected ${payToDecrypt.ciphertextDigest}, got ${computedDigest}.`
    })
  }
  return new Uint8Array(rawBytes)
}

/**
 * Atomically unlocks a `NIP-DS v2` `pay-to-decrypt` bundle once `preimageHex` is settled.
 */
export function unlockPayToDecryptBundle(input: {
  readonly payToDecrypt: NipMktPayToDecrypt
  readonly encryptedBundleBase64: string
  readonly preimageHex: string
  readonly pluginId: string
  readonly releaseDigest: string
  readonly sessionTagH: string
}): Uint8Array {
  const cleanPreimage = input.preimageHex.trim().toLowerCase()
  if (!isNonZeroLowerHex64(cleanPreimage)) {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_preimage_mismatch",
      message: "Unlock preimageHex must be a non-zero 64-hex string."
    })
  }
  const actualPaymentHash = sha256Hex(hexToBytes(cleanPreimage))
  if (actualPaymentHash !== input.payToDecrypt.paymentHash.trim().toLowerCase()) {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_preimage_mismatch",
      message: `Preimage SHA-256 (${actualPaymentHash}) !== paymentHash (${input.payToDecrypt.paymentHash}).`
    })
  }

  const combined = Buffer.from(
    verifyPayToDecryptCommitment(input.payToDecrypt, input.encryptedBundleBase64)
  )
  const body = combined.subarray(0, combined.byteLength - 16)
  const authTag = combined.subarray(combined.byteLength - 16)

  const { key, iv, aad } = derivePayToDecryptKeyAndIv({
    preimageHex: cleanPreimage,
    pluginId: input.pluginId,
    releaseDigest: input.releaseDigest,
    sessionTagH: input.sessionTagH
  })

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(authTag)
    const decrypted = Buffer.concat([decipher.update(body), decipher.final()])
    return new Uint8Array(decrypted)
  } catch {
    throw new NipMktClearingError({
      code: "pay_to_decrypt_unlock_failed",
      message: "AES-256-GCM authentication failed when unlocking pay-to-decrypt bundle."
    })
  } finally {
    key.fill(0)
    iv.fill(0)
  }
}

// ---------------------------------------------------------------------------
// Signed `NIP-MKT v1` (`kind:3188`) Event Builder, Verifier & Session Chain
// ---------------------------------------------------------------------------

export interface NipMktInnerPayload {
  readonly recordType: NipMktRecordType
  readonly pluginId: string
  readonly releaseDigest: string
  readonly quotedMsat: number
  readonly quotedUsdMicros?: number | undefined
  readonly encryptedBundleBase64?: string | undefined
  readonly body: Readonly<Record<string, unknown>>
}

export interface BuildSignedNipMktEventInput {
  readonly senderPrivateKeyHex: string
  readonly recipientPubkey: string
  readonly createdAt: number
  readonly sessionTagH: string
  readonly seq: number
  readonly prevRecordDigest: string | null
  readonly recordType: NipMktRecordType
  readonly pluginId: string
  readonly releaseDigest: string
  readonly quotedMsat: number
  readonly quotedUsdMicros?: number | undefined
  readonly payToDecrypt?: NipMktPayToDecrypt | null | undefined
  readonly encryptedBundleBase64?: string | undefined
  readonly body?: Readonly<Record<string, unknown>> | undefined
  readonly nip44NonceOverride?: Uint8Array | undefined
}

export interface SignedNipMktNegotiationMessage {
  readonly envelope: NipMktEnvelopeV1
  readonly envelopeJcs: string
  readonly recordDigest: string
  readonly nostrEvent: SignedNostrEvent
}

export function buildSignedNipMktEvent(
  input: BuildSignedNipMktEventInput
): SignedNipMktNegotiationMessage {
  const senderPubkey = getPublicKeyHex(input.senderPrivateKeyHex)
  const recipientPubkey = input.recipientPubkey.trim().toLowerCase()
  if (
    !isNonZeroLowerHex64(recipientPubkey) ||
    !isValidPluginId(input.pluginId) ||
    !isNonZeroLowerHex64(input.releaseDigest) ||
    !isSafePositiveInt(input.createdAt) ||
    !isSafePositiveInt(input.seq) ||
    !isSafeNonNegativeInt(input.quotedMsat)
  ) {
    throw new PluginWireValidationError({
      schemaId: NIP_MKT_V1_SCHEMA,
      reason: "invalid_mkt_build_input",
      message: "Invalid recipientPubkey, pluginId, releaseDigest, createdAt, seq, or quotedMsat."
    })
  }

  const innerPayload: NipMktInnerPayload = {
    recordType: input.recordType,
    pluginId: input.pluginId,
    releaseDigest: input.releaseDigest.toLowerCase(),
    quotedMsat: input.quotedMsat,
    ...(input.quotedUsdMicros !== undefined ? { quotedUsdMicros: input.quotedUsdMicros } : {}),
    ...(input.encryptedBundleBase64 !== undefined
      ? { encryptedBundleBase64: input.encryptedBundleBase64 }
      : {}),
    body: input.body ?? {}
  }

  const ciphertext = encryptNip44V2Payload(
    canonicalizeJcs(innerPayload),
    input.senderPrivateKeyHex,
    recipientPubkey,
    input.nip44NonceOverride
  )

  const tags: Array<Array<string>> = [
    ["p", recipientPubkey],
    ["h", input.sessionTagH],
    ["t", NIP_MKT_ARTIFACT_TAG],
    ["plugin", input.pluginId, input.releaseDigest.toLowerCase()],
    ["seq", String(input.seq)],
    ["record", input.recordType]
  ]

  // Pre-compute deterministic Nostr event ID over canonical NIP-44 ciphertext, then embed envelope
  const signedOuter = signNostrEvent(
    {
      pubkey: senderPubkey,
      created_at: input.createdAt,
      kind: NIP_MKT_ENVELOPE_KIND,
      tags,
      content: ciphertext
    },
    input.senderPrivateKeyHex
  )

  const envelope = validateNipMktEnvelopeV1({
    schema: NIP_MKT_V1_SCHEMA,
    kind: NIP_MKT_ENVELOPE_KIND,
    eventId: signedOuter.id,
    pubkey: senderPubkey,
    recipientPubkey,
    created_at: input.createdAt,
    envelopeTag: NIP_MKT_ARTIFACT_TAG,
    encryption: "nip44-v2",
    sessionTagH: input.sessionTagH,
    seq: input.seq,
    prevRecordDigest: input.prevRecordDigest,
    recordType: input.recordType,
    pluginId: input.pluginId,
    releaseDigest: input.releaseDigest.toLowerCase(),
    quotedMsat: input.quotedMsat,
    payToDecrypt: input.payToDecrypt ?? null,
    ciphertext
  })

  const envelopeJcs = encodeNipMktEnvelopeV1Jcs(envelope)
  const recordDigest = sha256HexJcs(envelope)

  return {
    envelope,
    envelopeJcs,
    recordDigest,
    nostrEvent: signedOuter
  }
}

export function verifyAndDecryptSignedNipMktMessage(input: {
  readonly envelopeOrJson: NipMktEnvelopeV1 | string | Record<string, unknown>
  readonly nostrEvent?: SignedNostrEvent | undefined
  readonly recipientPrivateKeyHex: string
}): {
  readonly envelope: NipMktEnvelopeV1
  readonly recordDigest: string
  readonly innerPayload: NipMktInnerPayload
} {
  if (typeof input.envelopeOrJson === "object" && input.envelopeOrJson !== null) {
    assertCommercialEventNotFrozenNip90(input.envelopeOrJson)
  }
  const envelope =
    typeof input.envelopeOrJson === "string"
      ? decodeNipMktEnvelopeV1Jcs(input.envelopeOrJson)
      : validateNipMktEnvelopeV1(input.envelopeOrJson)

  if (input.nostrEvent !== undefined) {
    assertCommercialEventNotFrozenNip90(input.nostrEvent)
    const sigCheck = verifyNostrEvent(input.nostrEvent)
    if (
      !sigCheck.ok ||
      input.nostrEvent.id !== envelope.eventId ||
      input.nostrEvent.pubkey !== envelope.pubkey ||
      input.nostrEvent.kind !== NIP_MKT_ENVELOPE_KIND ||
      input.nostrEvent.content !== envelope.ciphertext
    ) {
      throw new NipMktClearingError({
        code: "invalid_nostr_signature",
        message: sigCheck.ok
          ? "Signed Nostr event fields do not match NIP-MKT envelope."
          : sigCheck.reason
      })
    }
  }

  const decryptedJson = decryptNip44V2Payload(
    envelope.ciphertext,
    input.recipientPrivateKeyHex,
    envelope.pubkey
  )
  const innerPayload = JSON.parse(decryptedJson) as NipMktInnerPayload

  if (
    envelope.recordType === "pay_to_decrypt_bundle" &&
    envelope.payToDecrypt !== null &&
    innerPayload.encryptedBundleBase64 !== undefined
  ) {
    verifyPayToDecryptCommitment(envelope.payToDecrypt, innerPayload.encryptedBundleBase64)
  }

  return {
    envelope,
    recordDigest: sha256HexJcs(envelope),
    innerPayload
  }
}

/**
 * Tracks monotonic `(sessionTagH, seq, prevRecordDigest)` hash-chained `NIP-MKT v1` transcripts,
 * rejecting replays, sequence gaps, tampered `prevRecordDigest` links, and frozen `NIP-90` kinds.
 */
export class NipMktSessionLedger {
  private readonly recordsBySession = new Map<
    string,
    Array<{ readonly envelope: NipMktEnvelopeV1; readonly recordDigest: string }>
  >()

  appendEnvelope(rawEnvelope: unknown): {
    readonly envelope: NipMktEnvelopeV1
    readonly recordDigest: string
    readonly seq: number
  } {
    assertCommercialEventNotFrozenNip90(rawEnvelope)
    const envelope = validateNipMktEnvelopeV1(rawEnvelope)
    const chain = this.recordsBySession.get(envelope.sessionTagH) ?? []
    const expectedSeq = chain.length + 1
    const expectedPrev = chain.length === 0 ? null : chain[chain.length - 1]!.recordDigest

    if (envelope.seq !== expectedSeq || envelope.prevRecordDigest !== expectedPrev) {
      throw new NipMktClearingError({
        code: "session_sequence_violation",
        message: `NIP-MKT session "${envelope.sessionTagH}" expected seq=${expectedSeq} prev=${String(expectedPrev)}, got seq=${envelope.seq} prev=${String(envelope.prevRecordDigest)}.`
      })
    }

    const recordDigest = sha256HexJcs(envelope)
    chain.push({ envelope, recordDigest })
    this.recordsBySession.set(envelope.sessionTagH, chain)
    return { envelope, recordDigest, seq: envelope.seq }
  }

  getSessionTranscript(sessionTagH: string): ReadonlyArray<NipMktEnvelopeV1> {
    return (this.recordsBySession.get(sessionTagH) ?? []).map((item) => item.envelope)
  }

  getLatestRecordDigest(sessionTagH: string): string | null {
    const chain = this.recordsBySession.get(sessionTagH)
    if (!chain || chain.length === 0) return null
    return chain[chain.length - 1]!.recordDigest
  }
}

export const appendNipMktEnvelopeEffect = (
  ledger: NipMktSessionLedger,
  rawEnvelope: unknown
): Effect.Effect<
  { readonly envelope: NipMktEnvelopeV1; readonly recordDigest: string; readonly seq: number },
  NipMktClearingError | PluginWireValidationError
> =>
  Effect.try({
    try: () => ledger.appendEnvelope(rawEnvelope),
    catch: (err) =>
      err instanceof NipMktClearingError || err instanceof PluginWireValidationError
        ? err
        : new PluginWireValidationError({
            schemaId: NIP_MKT_V1_SCHEMA,
            reason: "append_mkt_envelope_failed",
            message: String(err)
          })
  })
