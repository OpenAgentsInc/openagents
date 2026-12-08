/**
 * `openagents.e2ee.v3` (`OA3E`) — Streaming, Key-Committing, Multi-Recipient
 * Hybrid Post-Quantum Envelope (TypeScript implementation matching
 * `docs/encryption/01-assurance-levels-and-pqc-architecture.md` §3).
 *
 * Suites:
 *   - `0x0201`: X25519 + ML-KEM-768  + XChaCha20-Poly1305-CTX (Standard NIST L3)
 *   - `0x0202`: X25519 + ML-KEM-1024 + XChaCha20-Poly1305-CTX (CNSA 2.0 / NIST L5)
 *   - `0x0203`: X25519 + ML-KEM-768  + AES-256-GCM
 *
 * Strictly isomorphic (zero `node:*` imports, zero Node `Buffer`) so browser,
 * WKWebView, Convex, and Node bundles all share one canonical implementation.
 * Plug in Node 24 native PQ crypto via `@openagentsinc/shared/node/e2ee-v3-node`
 * or a browser WASM/SubtleCrypto provider via `Oa3eCryptoProvider`.
 */

import { recordNonFatalError } from "./error-format.ts"
import {
  aes256GcmOpen,
  aes256GcmSeal,
  base64ToBytes,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  bytesToBase64,
  constantTimeEqual,
  hkdfSha256,
  randomBytes,
  readU16Be,
  readU32Be,
  readU64Be,
  sha3_256,
  writeU16Be,
  writeU32Be,
  writeU64Be,
  xchacha20Poly1305Open,
  xchacha20Poly1305Seal,
  zeroizeBytes
} from "./e2ee-v3-primitives.ts"
import { x25519Ecdh, x25519PublicFromSecret } from "./pqc-curve25519.ts"
import { mlkemDecapsInternal, mlkemEncaps, mlkemEncapsInternal, type MlKemLevel } from "./pqc-ml-kem.ts"
import { concatBytes, utf8Encode } from "./sha256.ts"

export const OA3E_MAGIC = new Uint8Array([0x4f, 0x41, 0x33, 0x45]) // "OA3E"
export const OA3E_VERSION = 3 as const
export const OA3E_HEADER_BYTES = 39 as const
export const OA3E_COMMIT_TAG_BYTES = 32 as const
export const OA3E_AEAD_TAG_BYTES = 16 as const
export const OA3E_KID_BYTES = 8 as const
export const OA3E_WRAPPED_DEK_BYTES = 48 as const // 32B DEK + 16B Poly1305 tag
export const OA3E_DEFAULT_CHUNK_SIZE = 65_536 as const
export const OA3E_MIN_CHUNK_SIZE = 4_096 as const
export const OA3E_MAX_CHUNK_SIZE = 1_048_576 as const
export const OA3E_MAX_RECIPIENTS = 64 as const

export const OA3E_FLAG_PQ_SENDER_SIG = 0x0001 as const
export const OA3E_FLAG_EPOCH_DERIVED_DEK = 0x0002 as const
export const OA3E_FLAG_HW_PSK = 0x0004 as const
export const OA3E_FLAGS_KNOWN_MASK = 0x0007 as const

export const OA3E_P256_PK_BYTES = 65 as const
export const OA3E_P256_SK_BYTES = 32 as const
export const OA3E_P256_SS_BYTES = 32 as const
export const OA3E_HW_PSK_RECIPIENT_768_BYTES = 1193 as const // kid(8) + capsule(1120) + eph_p256_pk(65)
export const OA3E_HW_PSK_RECIPIENT_1024_BYTES = 1673 as const // kid(8) + capsule(1600) + eph_p256_pk(65)

export const OA3E_OACI_NONCE_PREFIX_BYTES = 16 as const
export const OA3E_OACI_PAD_PREFIX_BYTES = 4 as const
export const OA3E_OACI_PAD_BUCKET_256 = 256 as const
export const OA3E_OACI_PAD_BUCKET_1024 = 1024 as const
export const OA3E_OACI_PAD_BUCKET_256K = 262_144 as const
export const OA3E_OACI_PAD_BUCKET_MAX = 16_777_216 as const
export const OA3E_OACI_MAX_REQUEST_ID_BYTES = 128 as const

export const OA3E_SUITE_MLKEM768_XCHACHA20 = 0x0201 as const
export const OA3E_SUITE_MLKEM1024_XCHACHA20 = 0x0202 as const // CNSA 2.0
export const OA3E_SUITE_MLKEM768_AES256GCM = 0x0203 as const

export type Oa3eSuiteId =
  | typeof OA3E_SUITE_MLKEM768_XCHACHA20
  | typeof OA3E_SUITE_MLKEM1024_XCHACHA20
  | typeof OA3E_SUITE_MLKEM768_AES256GCM

export type Oa3eKemAlgorithm = "x25519-ml-kem-768" | "x25519-ml-kem-1024"
export type Oa3eSigAlgorithm = "ed25519-ml-dsa-65" | "ed25519-ml-dsa-87"
export type Oa3eAeadAlgorithm = "xchacha20-poly1305" | "aes-256-gcm"

export interface Oa3eSuiteSpec {
  readonly suiteId: Oa3eSuiteId
  readonly name: string
  readonly kem: Oa3eKemAlgorithm
  readonly sig: Oa3eSigAlgorithm
  readonly aead: Oa3eAeadAlgorithm
  readonly kemPublicKeyBytes: number
  readonly kemCapsuleBytes: number
  readonly ed25519SigBytes: number
  readonly mldsaSigBytes: number
  readonly sigTrailerBytes: number
}

export const OA3E_SUITES: Readonly<Record<Oa3eSuiteId, Oa3eSuiteSpec>> = {
  [OA3E_SUITE_MLKEM768_XCHACHA20]: {
    suiteId: OA3E_SUITE_MLKEM768_XCHACHA20,
    name: "X25519+ML-KEM-768+XChaCha20-Poly1305-CTX",
    kem: "x25519-ml-kem-768",
    sig: "ed25519-ml-dsa-65",
    aead: "xchacha20-poly1305",
    kemPublicKeyBytes: 32 + 1184, // 1216
    kemCapsuleBytes: 32 + 1088, // 1120
    ed25519SigBytes: 64,
    mldsaSigBytes: 3309,
    sigTrailerBytes: OA3E_KID_BYTES + 64 + 3309
  },
  [OA3E_SUITE_MLKEM1024_XCHACHA20]: {
    suiteId: OA3E_SUITE_MLKEM1024_XCHACHA20,
    name: "X25519+ML-KEM-1024+XChaCha20-Poly1305-CTX (CNSA 2.0)",
    kem: "x25519-ml-kem-1024",
    sig: "ed25519-ml-dsa-87",
    aead: "xchacha20-poly1305",
    kemPublicKeyBytes: 32 + 1568, // 1600
    kemCapsuleBytes: 32 + 1568, // 1600
    ed25519SigBytes: 64,
    mldsaSigBytes: 4627,
    sigTrailerBytes: OA3E_KID_BYTES + 64 + 4627
  },
  [OA3E_SUITE_MLKEM768_AES256GCM]: {
    suiteId: OA3E_SUITE_MLKEM768_AES256GCM,
    name: "X25519+ML-KEM-768+AES-256-GCM",
    kem: "x25519-ml-kem-768",
    sig: "ed25519-ml-dsa-65",
    aead: "aes-256-gcm",
    kemPublicKeyBytes: 32 + 1184, // 1216
    kemCapsuleBytes: 32 + 1088, // 1120
    ed25519SigBytes: 64,
    mldsaSigBytes: 3309,
    sigTrailerBytes: OA3E_KID_BYTES + 64 + 3309
  }
}

export const getOa3eSuiteSpec = (suiteId: number): Oa3eSuiteSpec => {
  if (
    suiteId === OA3E_SUITE_MLKEM768_XCHACHA20 ||
    suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ||
    suiteId === OA3E_SUITE_MLKEM768_AES256GCM
  ) {
    return OA3E_SUITES[suiteId]
  }
  throw new Error(`Unsupported OA3E suite_id: 0x${suiteId.toString(16)}`)
}

// ---------------------------------------------------------------------------
// Pluggable Hybrid PQ KEM / Signature Provider Interface
// ---------------------------------------------------------------------------

export interface HybridKemKeyPair {
  readonly algorithm: Oa3eKemAlgorithm
  /** Concatenated raw public keys: X25519[32] || ML-KEM-{768|1024}_ek */
  readonly publicKey: Uint8Array
  /** Opaque private key encoding owned by the provider */
  readonly secretKey: Uint8Array
}

export interface HybridSigKeyPair {
  readonly algorithm: Oa3eSigAlgorithm
  /** Concatenated raw public keys: Ed25519[32] || ML-DSA-{65|87}_pk */
  readonly publicKey: Uint8Array
  /** Opaque private key encoding owned by the provider */
  readonly secretKey: Uint8Array
}

export interface HybridKemEncapResult {
  /** Concatenated capsule: X25519_eph[32] || ML-KEM-{768|1024}_ct */
  readonly capsule: Uint8Array
  /** 32-byte X-Wing-aligned combined shared secret */
  readonly sharedSecret: Uint8Array
}

export interface HybridSignature {
  readonly ed25519Sig: Uint8Array // 64 B
  readonly mldsaSig: Uint8Array // 3309 B (ML-DSA-65) or 4627 B (ML-DSA-87)
}

export interface HybridKemRawEncapResult {
  /** Concatenated capsule: X25519_eph[32] || ML-KEM-{768|1024}_ct */
  readonly capsule: Uint8Array
  /** Raw 32-byte X25519 ECDH shared secret */
  readonly x25519SharedSecret: Uint8Array
  /** Raw 32-byte ML-KEM shared secret */
  readonly mlkemSharedSecret: Uint8Array
}

export interface HybridKemRawDecapResult {
  readonly x25519SharedSecret: Uint8Array
  readonly mlkemSharedSecret: Uint8Array
}

export interface Oa3eCryptoProvider {
  readonly name: string
  generateKemKeyPair(algorithm: Oa3eKemAlgorithm): HybridKemKeyPair
  encapsulate(algorithm: Oa3eKemAlgorithm, recipientPublicKey: Uint8Array): HybridKemEncapResult
  decapsulate(
    algorithm: Oa3eKemAlgorithm,
    recipientSecretKey: Uint8Array,
    recipientPublicKey: Uint8Array,
    capsule: Uint8Array
  ): Uint8Array
  encapsulateRaw?(
    algorithm: Oa3eKemAlgorithm,
    recipientPublicKey: Uint8Array,
    ephemeralSeed64?: Uint8Array
  ): HybridKemRawEncapResult
  decapsulateRaw?(
    algorithm: Oa3eKemAlgorithm,
    recipientSecretKey: Uint8Array,
    capsule: Uint8Array
  ): HybridKemRawDecapResult
  generateSigKeyPair(algorithm: Oa3eSigAlgorithm): HybridSigKeyPair
  signHybrid(
    algorithm: Oa3eSigAlgorithm,
    secretKey: Uint8Array,
    message: Uint8Array
  ): HybridSignature
  verifyHybrid(
    algorithm: Oa3eSigAlgorithm,
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: HybridSignature
  ): boolean
}

let defaultProvider: Oa3eCryptoProvider | null = null

export const setDefaultOa3eCryptoProvider = (provider: Oa3eCryptoProvider | null): void => {
  defaultProvider = provider
}

export const getDefaultOa3eCryptoProvider = (): Oa3eCryptoProvider | null => defaultProvider

const requireProvider = (provider?: Oa3eCryptoProvider): Oa3eCryptoProvider => {
  const resolved = provider ?? defaultProvider
  if (!resolved) {
    throw new Error(
      "OA3E hybrid KEM/signature operation requires an Oa3eCryptoProvider. " +
        "Pass `{ provider }` or call `setDefaultOa3eCryptoProvider(createNodeOa3eCryptoProvider())`."
    )
  }
  return resolved
}

// ---------------------------------------------------------------------------
// Key Derivation & Identifiers
// ---------------------------------------------------------------------------

/** `kid = SHA3-256(publicKey)[0..8]` per OA3E §3.1 */
export const computeOa3eKeyId = (publicKey: Uint8Array): Uint8Array =>
  sha3_256(publicKey).slice(0, OA3E_KID_BYTES)

/**
 * X-Wing-aligned IND-CCA2 hybrid KEM combiner binding both shared secrets,
 * the recipient public key hash, and the capsule hash.
 */
export const combineHybridKemSecrets = (input: {
  readonly algorithm: Oa3eKemAlgorithm
  readonly x25519SharedSecret: Uint8Array
  readonly mlkemSharedSecret: Uint8Array
  readonly x25519EphemeralPub: Uint8Array
  readonly recipientPublicKey: Uint8Array
  readonly mlkemCiphertext: Uint8Array
}): Uint8Array => {
  const label = utf8Encode(`oa.e2ee.v3.kem.${input.algorithm}`)
  const pkHash = blake3Hash(input.recipientPublicKey)
  const ctHash = blake3Hash(input.mlkemCiphertext)
  const material = concatBytes(
    label,
    input.x25519SharedSecret,
    input.mlkemSharedSecret,
    input.x25519EphemeralPub,
    pkHash,
    ctHash
  )
  return blake3Hash(material, 32)
}

/** `CDEK(convId, epoch) = HKDF-SHA256(ASK_epoch, epoch_salt, "oa.conv.v3:" || convId || ":" || epoch)` */
export const deriveConversationDek = (
  askEpoch32: Uint8Array,
  conversationId: string,
  epochId: bigint | number
): Uint8Array => {
  if (askEpoch32.length !== 32) {
    throw new RangeError(`ASK_epoch must be 32 bytes (got ${askEpoch32.length})`)
  }
  const salt = writeU64Be(epochId)
  const info = utf8Encode(`oa.conv.v3:${conversationId}:${BigInt(epochId).toString()}`)
  return hkdfSha256(askEpoch32, salt, info, 32)
}

/** `STREAM_KEY(turnId) = HKDF-SHA256(CDEK, "", "oa.stream.v3:" || turnId)` */
export const deriveStreamDek = (cdek32: Uint8Array, turnId: string): Uint8Array => {
  if (cdek32.length !== 32) {
    throw new RangeError(`CDEK must be 32 bytes (got ${cdek32.length})`)
  }
  return hkdfSha256(cdek32, new Uint8Array(0), utf8Encode(`oa.stream.v3:${turnId}`), 32)
}

/** Per-envelope DEK derived deterministically from an epoch/conversation base key + objectId */
export const deriveEpochObjectDek = (
  epochBaseKey32: Uint8Array,
  epochId: bigint | number,
  objectId16: Uint8Array
): Uint8Array => {
  if (epochBaseKey32.length !== 32) {
    throw new RangeError(`Epoch base key must be 32 bytes (got ${epochBaseKey32.length})`)
  }
  if (objectId16.length !== 16) {
    throw new RangeError(`object_id must be 16 bytes (got ${objectId16.length})`)
  }
  return blake3Keyed(
    epochBaseKey32,
    concatBytes(utf8Encode("oa.e2ee.v3.epoch_dek"), writeU64Be(epochId), objectId16),
    32
  )
}

// ---------------------------------------------------------------------------
// Header & Wire Structures
// ---------------------------------------------------------------------------

export interface Oa3eRecipientWrap {
  readonly recipientKid: Uint8Array // 8 B
  readonly kemCapsule: Uint8Array // 1120 B or 1600 B
  readonly wrappedDek: Uint8Array // 48 B (or 0 B when OA3E_FLAG_HW_PSK is set)
  readonly ephP256Pk?: Uint8Array | undefined // 65 B SEC1 uncompressed when OA3E_FLAG_HW_PSK is set
}

export interface Oa3eParsedHeader {
  readonly version: typeof OA3E_VERSION
  readonly suiteId: Oa3eSuiteId
  readonly suite: Oa3eSuiteSpec
  readonly epochId: bigint
  readonly objectId: Uint8Array // 16 B
  readonly chunkSize: number
  readonly flags: number
  readonly hasSenderSignature: boolean
  readonly isEpochDerivedDek: boolean
  readonly hasHwPsk: boolean
  readonly recipientCount: number
  readonly recipients: ReadonlyArray<Oa3eRecipientWrap>
  readonly headerBytes: Uint8Array
  readonly recipientsBytes: Uint8Array
  readonly headerHash: Uint8Array // 32 B
  readonly commitTag: Uint8Array // 32 B
  readonly streamOffset: number
}

export interface SealOa3eOptions {
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly epochId?: bigint | number | undefined
  readonly objectId?: Uint8Array | undefined
  readonly chunkSize?: number | undefined
  readonly aad?: Uint8Array | string | undefined
  /** Epoch-derived DEK mode (`flags.bit1 = 1`): 32-byte base key (ASK_epoch or CDEK). */
  readonly epochBaseKey?: Uint8Array | undefined
  /** Direct 32-byte DEK mode (`flags.bit1 = 1`, `n_recipients = 0`): pre-derived DEK for cross-host OA3E interop. */
  readonly directDek?: Uint8Array | undefined
  /** Multi-recipient inline KEM mode (`flags.bit1 = 0`): recipient hybrid KEM public keys. */
  readonly recipientPublicKeys?: ReadonlyArray<Uint8Array> | undefined
  /** Optional sender hybrid signing key pair (`flags.bit0 = 1`). */
  readonly senderSigKeyPair?: HybridSigKeyPair | undefined
  /** Optional hardware-resident P-256 SEC1 uncompressed public key (65 B) enabling OA3E_FLAG_HW_PSK (0x0004). */
  readonly hwPskPublicKey?: Uint8Array | undefined
  /** Optional deterministic 32 B ephemeral P-256 scalar for OA3E_FLAG_HW_PSK KAT verification. */
  readonly ephemeralP256SecretKey?: Uint8Array | undefined
  /** Optional deterministic 64 B ephemeral KEM seed (x25519_sk[32] || mlkem_m[32]) for KAT verification. */
  readonly ephemeralKemSeed64?: Uint8Array | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface OpenOa3eOptions {
  readonly aad?: Uint8Array | string | undefined
  /** Required when `flags.bit1 = 1` (epoch-derived DEK mode), unless `directDek` is supplied. */
  readonly epochBaseKey?: Uint8Array | undefined
  /** Pre-derived 32-byte DEK when opening a `flags.bit1 = 1`, `n_recipients = 0` envelope directly. */
  readonly directDek?: Uint8Array | undefined
  /** Required when `flags.bit1 = 0` (multi-recipient KEM wrap or HW-PSK mode). */
  readonly recipientKeyPair?: HybridKemKeyPair | undefined
  /** Raw Coax-layout recipient secret key (`x25519_sk[32] || mlkem_dk`) for cross-host HW-PSK interop. */
  readonly recipientSecretKeyRaw?: Uint8Array | undefined
  /** Required when `flags & OA3E_FLAG_HW_PSK !== 0`: endpoint's 65-byte SEC1 P-256 public key. */
  readonly hwPskPublicKey?: Uint8Array | undefined
  /** Hardware-computed 32-byte P-256 ECDH shared secret `z_hw` (SE / TPM2 / TEE) for `OA3E_FLAG_HW_PSK`. */
  readonly hwPskSharedSecret?: Uint8Array | undefined
  /** Software P-256 scalar (32 B) to compute `z_hw` locally if `hwPskSharedSecret` is not provided. */
  readonly hwPskSecretKey?: Uint8Array | undefined
  /** Optional sender public key to verify `flags.bit0 = 1` signature (required if `requireSenderSignature` is true). */
  readonly senderSigPublicKey?: Uint8Array | undefined
  readonly requireSenderSignature?: boolean | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface OpenOa3eResult {
  readonly plaintext: Uint8Array
  readonly header: Oa3eParsedHeader
  readonly senderVerified: boolean
  readonly senderKid: Uint8Array | null
  readonly chunkCount: number
}

// ---------------------------------------------------------------------------
// Internal Wire Helpers
// ---------------------------------------------------------------------------

const normalizeAad = (aad: Uint8Array | string | undefined): Uint8Array => {
  if (aad === undefined) return new Uint8Array(0)
  return typeof aad === "string" ? utf8Encode(aad) : aad
}

export const encodeOa3eHeader = (input: {
  readonly suiteId: Oa3eSuiteId
  readonly epochId: bigint | number
  readonly objectId: Uint8Array
  readonly chunkSize: number
  readonly flags: number
  readonly recipientCount: number
}): Uint8Array => {
  getOa3eSuiteSpec(input.suiteId)
  if (input.objectId.length !== 16) {
    throw new RangeError(`OA3E objectId must be 16 bytes (got ${input.objectId.length})`)
  }
  if (
    !Number.isInteger(input.chunkSize) ||
    input.chunkSize < OA3E_MIN_CHUNK_SIZE ||
    input.chunkSize > OA3E_MAX_CHUNK_SIZE
  ) {
    throw new RangeError(
      `OA3E chunkSize must be an integer in ${OA3E_MIN_CHUNK_SIZE}..${OA3E_MAX_CHUNK_SIZE}`
    )
  }
  return concatBytes(
    OA3E_MAGIC,
    new Uint8Array([OA3E_VERSION]),
    writeU16Be(input.suiteId),
    writeU64Be(input.epochId),
    input.objectId,
    writeU32Be(input.chunkSize),
    writeU16Be(input.flags),
    writeU16Be(input.recipientCount)
  )
}

export const computeOa3eHeaderHash = (
  headerBytes: Uint8Array,
  recipientsBytes: Uint8Array = new Uint8Array(0)
): Uint8Array =>
  blake3Hash(concatBytes(utf8Encode("oa.e2ee.v3.hdr"), headerBytes, recipientsBytes), 32)

export const computeOa3eCommitTag = (dek32: Uint8Array, headerHash: Uint8Array): Uint8Array =>
  blake3Keyed(dek32, concatBytes(utf8Encode("oa.e2ee.v3.commit"), headerHash), 32)

export const deriveOa3eChunkKey = (
  dek32: Uint8Array,
  headerHash: Uint8Array,
  chunkIndex: bigint | number,
  isFinal: number | boolean
): Uint8Array =>
  blake3Keyed(
    dek32,
    concatBytes(
      utf8Encode("oa.e2ee.v3.chunk"),
      headerHash,
      writeU64Be(chunkIndex),
      new Uint8Array([isFinal ? 1 : 0])
    ),
    32
  )

export const buildOa3eChunkAad = (
  headerHash: Uint8Array,
  chunkIndex: bigint | number,
  isFinal: number | boolean,
  callerAadHash: Uint8Array
): Uint8Array =>
  concatBytes(
    headerHash,
    writeU64Be(chunkIndex),
    new Uint8Array([isFinal ? 1 : 0]),
    callerAadHash
  )

const computeHeaderHash = computeOa3eHeaderHash
const computeCommitTag = computeOa3eCommitTag
const deriveChunkKey = deriveOa3eChunkKey
const buildChunkAad = buildOa3eChunkAad

const computeTagMerkleRoot = (tags: ReadonlyArray<Uint8Array>): Uint8Array => {
  if (tags.length === 0) {
    return blake3Hash(utf8Encode("oa.e2ee.v3.merkle.empty"), 32)
  }
  let level: Array<Uint8Array> = tags.map((tag, idx) =>
    blake3Hash(concatBytes(new Uint8Array([0x00]), writeU64Be(idx), tag), 32)
  )
  while (level.length > 1) {
    const next: Array<Uint8Array> = []
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!
      const right = i + 1 < level.length ? level[i + 1]! : left
      next.push(blake3Hash(concatBytes(new Uint8Array([0x01]), left, right), 32))
    }
    level = next
  }
  return level[0]!
}

const buildSignatureTranscript = (
  headerHash: Uint8Array,
  commitTag: Uint8Array,
  tags: ReadonlyArray<Uint8Array>
): Uint8Array =>
  concatBytes(
    utf8Encode("oa.e2ee.v3.sig"),
    headerHash,
    commitTag,
    computeTagMerkleRoot(tags)
  )

const sealChunkAead = (
  aead: Oa3eAeadAlgorithm,
  chunkKey32: Uint8Array,
  chunkIndex: bigint,
  aad: Uint8Array,
  plaintext: Uint8Array
): Uint8Array => {
  if (aead === "aes-256-gcm") {
    const nonce12 = concatBytes(new Uint8Array(4), writeU64Be(chunkIndex))
    return aes256GcmSeal(chunkKey32, nonce12, aad, plaintext)
  }
  const nonce24 = concatBytes(new Uint8Array(16), writeU64Be(chunkIndex))
  return xchacha20Poly1305Seal(chunkKey32, nonce24, aad, plaintext)
}

const openChunkAead = (
  aead: Oa3eAeadAlgorithm,
  chunkKey32: Uint8Array,
  chunkIndex: bigint,
  aad: Uint8Array,
  ciphertextWithTag: Uint8Array
): Uint8Array => {
  if (aead === "aes-256-gcm") {
    const nonce12 = concatBytes(new Uint8Array(4), writeU64Be(chunkIndex))
    return aes256GcmOpen(chunkKey32, nonce12, aad, ciphertextWithTag)
  }
  const nonce24 = concatBytes(new Uint8Array(16), writeU64Be(chunkIndex))
  return xchacha20Poly1305Open(chunkKey32, nonce24, aad, ciphertextWithTag)
}

export const sealOa3eChunk = (input: {
  readonly suiteId: Oa3eSuiteId
  readonly dek32: Uint8Array
  readonly headerHash: Uint8Array
  readonly callerAadHash: Uint8Array
  readonly chunkIndex: bigint | number
  readonly isFinal: boolean | number
  readonly plaintext: Uint8Array
}): Uint8Array => {
  const suite = getOa3eSuiteSpec(input.suiteId)
  const chunkIndex = BigInt(input.chunkIndex)
  const isFinal = input.isFinal ? 1 : 0
  const chunkKey = deriveChunkKey(input.dek32, input.headerHash, chunkIndex, isFinal)
  const chunkAad = buildChunkAad(input.headerHash, chunkIndex, isFinal, input.callerAadHash)
  try {
    return sealChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, input.plaintext)
  } finally {
    zeroizeBytes(chunkKey)
  }
}

export const openOa3eChunk = (input: {
  readonly suiteId: Oa3eSuiteId
  readonly dek32: Uint8Array
  readonly headerHash: Uint8Array
  readonly callerAadHash: Uint8Array
  readonly chunkIndex: bigint | number
  readonly isFinal: boolean | number
  readonly ciphertextWithTag: Uint8Array
}): Uint8Array => {
  const suite = getOa3eSuiteSpec(input.suiteId)
  const chunkIndex = BigInt(input.chunkIndex)
  const isFinal = input.isFinal ? 1 : 0
  const chunkKey = deriveChunkKey(input.dek32, input.headerHash, chunkIndex, isFinal)
  const chunkAad = buildChunkAad(input.headerHash, chunkIndex, isFinal, input.callerAadHash)
  try {
    return openChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, input.ciphertextWithTag)
  } finally {
    zeroizeBytes(chunkKey)
  }
}

// ---------------------------------------------------------------------------
// Public API: inspectOa3eHeader, sealOa3e, openOa3e
// ---------------------------------------------------------------------------

export const inspectOa3eHeader = (envelope: Uint8Array): Oa3eParsedHeader => {
  if (envelope.length < OA3E_HEADER_BYTES + OA3E_COMMIT_TAG_BYTES + OA3E_AEAD_TAG_BYTES) {
    throw new Error("OA3E envelope truncated: shorter than minimum header + commit + tag")
  }
  for (let i = 0; i < 4; i++) {
    if (envelope[i] !== OA3E_MAGIC[i]) {
      throw new Error("Invalid OA3E magic header")
    }
  }
  const version = envelope[4]!
  if (version !== OA3E_VERSION) {
    throw new Error(`Unsupported OA3E version: ${version}`)
  }
  const suiteIdRaw = readU16Be(envelope, 5)
  const suite = getOa3eSuiteSpec(suiteIdRaw)
  const epochId = readU64Be(envelope, 7)
  const objectId = envelope.slice(15, 31)
  const chunkSize = readU32Be(envelope, 31)
  if (chunkSize < OA3E_MIN_CHUNK_SIZE || chunkSize > OA3E_MAX_CHUNK_SIZE) {
    throw new Error(
      `Invalid OA3E chunk_size ${chunkSize} (must be in ${OA3E_MIN_CHUNK_SIZE}..${OA3E_MAX_CHUNK_SIZE})`
    )
  }
  const flags = readU16Be(envelope, 35)
  if ((flags & ~OA3E_FLAGS_KNOWN_MASK) !== 0) {
    throw new Error(`Unknown OA3E flags bit set: 0x${flags.toString(16)}`)
  }
  const hasSenderSignature = (flags & OA3E_FLAG_PQ_SENDER_SIG) !== 0
  const isEpochDerivedDek = (flags & OA3E_FLAG_EPOCH_DERIVED_DEK) !== 0
  const hasHwPsk = (flags & OA3E_FLAG_HW_PSK) !== 0
  const recipientCount = readU16Be(envelope, 37)

  if (isEpochDerivedDek && (hasHwPsk || recipientCount !== 0)) {
    throw new Error(
      "OA3E invalid header: epoch_derived_dek forbids HW-PSK and requires n_recipients=0"
    )
  }
  if (hasHwPsk) {
    if (
      suite.suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
      suite.suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20
    ) {
      throw new Error(
        `OA3E invalid header: OA3E_FLAG_HW_PSK requires suite 0x0201 or 0x0202 (got 0x${suite.suiteId.toString(16)})`
      )
    }
    if (recipientCount !== 1) {
      throw new Error(
        `OA3E invalid header: OA3E_FLAG_HW_PSK requires n_recipients=1 (got ${recipientCount})`
      )
    }
  } else if (!isEpochDerivedDek && (recipientCount < 1 || recipientCount > OA3E_MAX_RECIPIENTS)) {
    throw new Error(
      `OA3E invalid header: n_recipients=${recipientCount} (must be 1..${OA3E_MAX_RECIPIENTS})`
    )
  }

  const entrySize = hasHwPsk
    ? OA3E_KID_BYTES + suite.kemCapsuleBytes + OA3E_P256_PK_BYTES
    : OA3E_KID_BYTES + suite.kemCapsuleBytes + OA3E_WRAPPED_DEK_BYTES
  const recipientsTotalBytes = recipientCount * entrySize
  const commitOffset = OA3E_HEADER_BYTES + recipientsTotalBytes
  const streamOffset = commitOffset + OA3E_COMMIT_TAG_BYTES
  const minTotal =
    streamOffset + OA3E_AEAD_TAG_BYTES + (hasSenderSignature ? suite.sigTrailerBytes : 0)
  if (envelope.length < minTotal) {
    throw new Error("OA3E envelope truncated in recipient wraps or commitment tag")
  }

  const headerBytes = envelope.slice(0, OA3E_HEADER_BYTES)
  const recipientsBytes = envelope.slice(OA3E_HEADER_BYTES, commitOffset)
  const recipients: Array<Oa3eRecipientWrap> = []
  let pos = OA3E_HEADER_BYTES
  for (let i = 0; i < recipientCount; i++) {
    const recipientKid = envelope.slice(pos, pos + OA3E_KID_BYTES)
    pos += OA3E_KID_BYTES
    const kemCapsule = envelope.slice(pos, pos + suite.kemCapsuleBytes)
    pos += suite.kemCapsuleBytes
    if (hasHwPsk) {
      const ephP256Pk = envelope.slice(pos, pos + OA3E_P256_PK_BYTES)
      pos += OA3E_P256_PK_BYTES
      if (!isValidP256PublicKey(ephP256Pk)) {
        throw new Error("OA3E invalid header: ephemeral P-256 public key is not a valid SEC1 point on P-256")
      }
      recipients.push({ recipientKid, kemCapsule, wrappedDek: new Uint8Array(0), ephP256Pk })
    } else {
      const wrappedDek = envelope.slice(pos, pos + OA3E_WRAPPED_DEK_BYTES)
      pos += OA3E_WRAPPED_DEK_BYTES
      recipients.push({ recipientKid, kemCapsule, wrappedDek })
    }
  }

  const headerHash = computeHeaderHash(headerBytes, recipientsBytes)
  const commitTag = envelope.slice(commitOffset, streamOffset)

  return {
    version: OA3E_VERSION,
    suiteId: suite.suiteId,
    suite,
    epochId,
    objectId,
    chunkSize,
    flags,
    hasSenderSignature,
    isEpochDerivedDek,
    hasHwPsk,
    recipientCount,
    recipients,
    headerBytes,
    recipientsBytes,
    headerHash,
    commitTag,
    streamOffset
  }
}

export const sealOa3e = (plaintext: Uint8Array, options: SealOa3eOptions): Uint8Array => {
  if (options.hwPskPublicKey !== undefined) {
    const recipientKeys = options.recipientPublicKeys ?? []
    if (recipientKeys.length !== 1) {
      throw new Error("OA3E_FLAG_HW_PSK requires exactly one recipientPublicKey")
    }
    if (options.epochBaseKey !== undefined || options.directDek !== undefined) {
      throw new Error("OA3E_FLAG_HW_PSK cannot be combined with epochBaseKey or directDek")
    }
    const res = sealOa3eHwPsk(plaintext, {
      suiteId:
        options.suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20
          ? OA3E_SUITE_MLKEM1024_XCHACHA20
          : OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: options.epochId,
      objectId: options.objectId,
      chunkSize: options.chunkSize,
      aad: options.aad,
      recipientPublicKey: recipientKeys[0]!,
      hwPskPublicKey: options.hwPskPublicKey,
      ephemeralP256SecretKey: options.ephemeralP256SecretKey,
      ephemeralKemSeed64: options.ephemeralKemSeed64,
      senderSigKeyPair: options.senderSigKeyPair,
      provider: options.provider
    })
    zeroizeOaciSubkeys(res.subkeys)
    return res.envelope
  }
  const suiteId = options.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  const suite = getOa3eSuiteSpec(suiteId)
  const epochId = BigInt(options.epochId ?? 0)
  const objectId = options.objectId ? new Uint8Array(options.objectId) : randomBytes(16)
  if (objectId.length !== 16) {
    throw new RangeError(`OA3E objectId must be 16 bytes (got ${objectId.length})`)
  }

  const chunkSize = options.chunkSize ?? OA3E_DEFAULT_CHUNK_SIZE
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < OA3E_MIN_CHUNK_SIZE ||
    chunkSize > OA3E_MAX_CHUNK_SIZE
  ) {
    throw new RangeError(
      `OA3E chunkSize must be an integer in ${OA3E_MIN_CHUNK_SIZE}..${OA3E_MAX_CHUNK_SIZE}`
    )
  }

  const hasEpochBase = options.epochBaseKey !== undefined
  const hasDirectDek = options.directDek !== undefined
  const isEpochDerived = hasEpochBase || hasDirectDek
  const recipientKeys = options.recipientPublicKeys ?? []
  if (hasEpochBase && hasDirectDek) {
    throw new Error("Specify either epochBaseKey or directDek, not both")
  }
  if (isEpochDerived && recipientKeys.length > 0) {
    throw new Error("Specify either epochBaseKey/directDek or recipientPublicKeys, not both")
  }
  if (!isEpochDerived && recipientKeys.length === 0) {
    throw new Error(
      "sealOa3e requires epochBaseKey, directDek, or at least one recipientPublicKey"
    )
  }
  if (hasDirectDek && options.directDek!.length !== 32) {
    throw new RangeError(`OA3E directDek must be 32 bytes (got ${options.directDek!.length})`)
  }
  if (recipientKeys.length > OA3E_MAX_RECIPIENTS) {
    throw new RangeError(`Too many OA3E recipients: ${recipientKeys.length} > ${OA3E_MAX_RECIPIENTS}`)
  }

  const hasSig = options.senderSigKeyPair !== undefined
  if (hasSig && options.senderSigKeyPair!.algorithm !== suite.sig) {
    throw new Error(
      `Sender signature key algorithm ${options.senderSigKeyPair!.algorithm} does not match suite ${suite.sig}`
    )
  }

  const flags =
    (hasSig ? OA3E_FLAG_PQ_SENDER_SIG : 0) | (isEpochDerived ? OA3E_FLAG_EPOCH_DERIVED_DEK : 0)
  const nRecipients = isEpochDerived ? 0 : recipientKeys.length

  const headerBytes = encodeOa3eHeader({
    suiteId,
    epochId,
    objectId,
    chunkSize,
    flags,
    recipientCount: nRecipients
  })

  const dek32 = hasDirectDek
    ? new Uint8Array(options.directDek!)
    : hasEpochBase
      ? deriveEpochObjectDek(options.epochBaseKey!, epochId, objectId)
      : randomBytes(32)

  try {
    const recipientParts: Array<Uint8Array> = []
    if (!isEpochDerived) {
      const provider = requireProvider(options.provider)
      const wrapNonce = new Uint8Array(24)
      for (const pub of recipientKeys) {
        if (pub.length !== suite.kemPublicKeyBytes) {
          throw new RangeError(
            `Recipient KEM public key must be ${suite.kemPublicKeyBytes} bytes for ${suite.kem} (got ${pub.length})`
          )
        }
        const kid = computeOa3eKeyId(pub)
        const { capsule, sharedSecret } = provider.encapsulate(suite.kem, pub)
        if (capsule.length !== suite.kemCapsuleBytes || sharedSecret.length !== 32) {
          throw new Error(`Provider ${provider.name} returned invalid KEM capsule/secret sizes`)
        }
        const kek = blake3Keyed(
          sharedSecret,
          concatBytes(utf8Encode("oa.e2ee.v3.wrap"), headerBytes, kid),
          32
        )
        const wrapAad = concatBytes(headerBytes, kid, capsule)
        const wrappedDek = xchacha20Poly1305Seal(kek, wrapNonce, wrapAad, dek32)
        zeroizeBytes(sharedSecret)
        zeroizeBytes(kek)
        recipientParts.push(kid, capsule, wrappedDek)
      }
    }

    const recipientsBytes = concatBytes(...recipientParts)
    const headerHash = computeHeaderHash(headerBytes, recipientsBytes)
    const commitTag = computeCommitTag(dek32, headerHash)
    const callerAadHash = blake3Hash(normalizeAad(options.aad), 32)

    const chunkParts: Array<Uint8Array> = []
    const chunkTags: Array<Uint8Array> = []
    const totalChunks = plaintext.length === 0 ? 1 : Math.ceil(plaintext.length / chunkSize)

    for (let k = 0; k < totalChunks; k++) {
      const start = k * chunkSize
      const end = Math.min(plaintext.length, start + chunkSize)
      const ptChunk = plaintext.subarray(start, end)
      const isFinal = k === totalChunks - 1 ? 1 : 0
      const chunkIndex = BigInt(k)
      const chunkKey = deriveChunkKey(dek32, headerHash, chunkIndex, isFinal)
      const chunkAad = buildChunkAad(headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        const ctChunk = sealChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ptChunk)
        chunkParts.push(ctChunk)
        chunkTags.push(ctChunk.subarray(ctChunk.length - OA3E_AEAD_TAG_BYTES))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    const parts: Array<Uint8Array> = [headerBytes, recipientsBytes, commitTag, ...chunkParts]

    if (hasSig) {
      const provider = requireProvider(options.provider)
      const sigKp = options.senderSigKeyPair!
      const senderKid = computeOa3eKeyId(sigKp.publicKey)
      const transcript = buildSignatureTranscript(headerHash, commitTag, chunkTags)
      const sig = provider.signHybrid(suite.sig, sigKp.secretKey, transcript)
      if (sig.ed25519Sig.length !== suite.ed25519SigBytes || sig.mldsaSig.length !== suite.mldsaSigBytes) {
        throw new Error(`Provider ${provider.name} returned invalid hybrid signature sizes`)
      }
      parts.push(senderKid, sig.ed25519Sig, sig.mldsaSig)
    }

    return concatBytes(...parts)
  } finally {
    zeroizeBytes(dek32)
  }
}

export const openOa3e = (envelope: Uint8Array, options: OpenOa3eOptions): OpenOa3eResult => {
  const header = inspectOa3eHeader(envelope)
  if (header.hasHwPsk) {
    const res = openOa3eHwPsk(envelope, {
      aad: options.aad,
      recipientKeyPair: options.recipientKeyPair,
      recipientSecretKeyRaw: options.recipientSecretKeyRaw,
      hwPskPublicKey: options.hwPskPublicKey,
      hwPskSharedSecret: options.hwPskSharedSecret,
      hwPskSecretKey: options.hwPskSecretKey,
      senderSigPublicKey: options.senderSigPublicKey,
      requireSenderSignature: options.requireSenderSignature,
      provider: options.provider
    })
    zeroizeOaciSubkeys(res.subkeys)
    return {
      plaintext: res.plaintext,
      header: res.header,
      senderVerified: res.senderVerified,
      senderKid: res.senderKid,
      chunkCount: res.chunkCount
    }
  }
  const { suite } = header

  if (options.requireSenderSignature && !header.hasSenderSignature) {
    throw new Error("OA3E envelope missing required PQ sender signature")
  }

  let dek32: Uint8Array
  if (header.isEpochDerivedDek) {
    if (options.directDek !== undefined && options.epochBaseKey !== undefined) {
      throw new Error("Specify either epochBaseKey or directDek, not both")
    }
    if (options.directDek !== undefined) {
      if (options.directDek.length !== 32) {
        throw new RangeError(`OA3E directDek must be 32 bytes (got ${options.directDek.length})`)
      }
      dek32 = new Uint8Array(options.directDek)
    } else if (options.epochBaseKey !== undefined) {
      dek32 = deriveEpochObjectDek(options.epochBaseKey, header.epochId, header.objectId)
    } else {
      throw new Error(
        "OA3E envelope uses epoch_derived_dek; epochBaseKey or directDek is required to open"
      )
    }
  } else {
    if (!options.recipientKeyPair) {
      throw new Error("OA3E envelope uses KEM wraps; recipientKeyPair is required to open")
    }
    if (options.recipientKeyPair.algorithm !== suite.kem) {
      throw new Error(
        `Recipient KEM key algorithm ${options.recipientKeyPair.algorithm} does not match suite ${suite.kem}`
      )
    }
    const provider = requireProvider(options.provider)
    const myKid = computeOa3eKeyId(options.recipientKeyPair.publicKey)
    const matching = header.recipients.filter((r) => constantTimeEqual(r.recipientKid, myKid))
    if (matching.length === 0) {
      throw new Error("OA3E decryption failed: recipient key ID not found in envelope")
    }
    const wrapNonce = new Uint8Array(24)
    let unwrapped: Uint8Array | null = null
    for (const entry of matching) {
      try {
        const sharedSecret = provider.decapsulate(
          suite.kem,
          options.recipientKeyPair.secretKey,
          options.recipientKeyPair.publicKey,
          entry.kemCapsule
        )
        const kek = blake3Keyed(
          sharedSecret,
          concatBytes(utf8Encode("oa.e2ee.v3.wrap"), header.headerBytes, entry.recipientKid),
          32
        )
        const wrapAad = concatBytes(header.headerBytes, entry.recipientKid, entry.kemCapsule)
        try {
          unwrapped = xchacha20Poly1305Open(kek, wrapNonce, wrapAad, entry.wrappedDek)
          break
        } finally {
          zeroizeBytes(sharedSecret)
          zeroizeBytes(kek)
        }
      } catch (err) {
        recordNonFatalError("e2ee-v3.tryUnwrapRecipient", err)
      }
    }
    if (!unwrapped || unwrapped.length !== 32) {
      throw new Error("OA3E decryption failed: unable to unwrap DEK for recipient")
    }
    dek32 = unwrapped
  }

  try {
    // Verify 32-byte key-commitment tag BEFORE decrypting any chunk
    const expectedCommit = computeCommitTag(dek32, header.headerHash)
    if (!constantTimeEqual(header.commitTag, expectedCommit)) {
      throw new Error("OA3E key commitment verification failed")
    }

    const streamEnd = header.hasSenderSignature
      ? envelope.length - suite.sigTrailerBytes
      : envelope.length
    if (streamEnd < header.streamOffset + OA3E_AEAD_TAG_BYTES) {
      throw new Error("OA3E envelope truncated in chunk stream")
    }

    const streamBytes = envelope.subarray(header.streamOffset, streamEnd)
    const stride = header.chunkSize + OA3E_AEAD_TAG_BYTES
    const chunkCount = Math.ceil(streamBytes.length / stride)
    if (chunkCount === 0) {
      throw new Error("OA3E envelope contains zero chunks")
    }
    const lastChunkLen = streamBytes.length - (chunkCount - 1) * stride
    if (lastChunkLen < OA3E_AEAD_TAG_BYTES) {
      throw new Error("OA3E final chunk shorter than 16-byte AEAD authentication tag")
    }

    // Collect chunk tags for optional PQ sender signature verification BEFORE returning plaintext
    const chunkTags: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cEnd = Math.min(streamBytes.length, (k + 1) * stride)
      chunkTags.push(streamBytes.subarray(cEnd - OA3E_AEAD_TAG_BYTES, cEnd))
    }

    let senderVerified = false
    let senderKid: Uint8Array | null = null
    if (header.hasSenderSignature) {
      const sigStart = streamEnd
      senderKid = envelope.slice(sigStart, sigStart + OA3E_KID_BYTES)
      const ed25519Sig = envelope.subarray(
        sigStart + OA3E_KID_BYTES,
        sigStart + OA3E_KID_BYTES + suite.ed25519SigBytes
      )
      const mldsaSig = envelope.subarray(
        sigStart + OA3E_KID_BYTES + suite.ed25519SigBytes,
        envelope.length
      )

      if (options.senderSigPublicKey !== undefined) {
        const expectedSenderKid = computeOa3eKeyId(options.senderSigPublicKey)
        if (!constantTimeEqual(senderKid, expectedSenderKid)) {
          throw new Error("OA3E sender signature verification failed: sender_kid mismatch")
        }
        const provider = requireProvider(options.provider)
        const transcript = buildSignatureTranscript(header.headerHash, header.commitTag, chunkTags)
        const valid = provider.verifyHybrid(suite.sig, options.senderSigPublicKey, transcript, {
          ed25519Sig,
          mldsaSig
        })
        if (!valid) {
          throw new Error("OA3E hybrid Ed25519 + ML-DSA sender signature verification failed")
        }
        senderVerified = true
      } else if (options.requireSenderSignature) {
        throw new Error("OA3E requireSenderSignature=true requires senderSigPublicKey")
      }
    }

    const callerAadHash = blake3Hash(normalizeAad(options.aad), 32)
    const plainChunks: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cStart = k * stride
      const cEnd = Math.min(streamBytes.length, cStart + stride)
      const ctChunk = streamBytes.subarray(cStart, cEnd)
      const isFinal = k === chunkCount - 1 ? 1 : 0
      const chunkIndex = BigInt(k)
      const chunkKey = deriveChunkKey(dek32, header.headerHash, chunkIndex, isFinal)
      const chunkAad = buildChunkAad(header.headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        plainChunks.push(openChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ctChunk))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    return {
      plaintext: concatBytes(...plainChunks),
      header,
      senderVerified,
      senderKid,
      chunkCount
    }
  } finally {
    zeroizeBytes(dek32)
  }
}

export const sealOa3eBase64 = (plaintext: Uint8Array, options: SealOa3eOptions): string =>
  bytesToBase64(sealOa3e(plaintext, options))

export const openOa3eBase64 = (envelopeB64: string, options: OpenOa3eOptions): OpenOa3eResult =>
  openOa3e(base64ToBytes(envelopeB64), options)

// ---------------------------------------------------------------------------
// Pure-ES2022 NIST P-256 (secp256r1) ECDH & SEC1 Validation (Zero .wasm)
// ---------------------------------------------------------------------------

const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
const P256_GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n
const P256_GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n

interface P256ProjPoint {
  readonly x: bigint
  readonly y: bigint
  readonly z: bigint
}

const p256ModP = (a: bigint): bigint => {
  const r = a % P256_P
  return r < 0n ? r + P256_P : r
}

const p256ModInvP = (a: bigint): bigint => {
  let t = 0n
  let newT = 1n
  let r = P256_P
  let newR = p256ModP(a)
  while (newR !== 0n) {
    const q = r / newR
    const nextT = t - q * newT
    t = newT
    newT = nextT
    const nextR = r - q * newR
    r = newR
    newR = nextR
  }
  if (r !== 1n) throw new Error("P-256 field element is not invertible")
  return t < 0n ? t + P256_P : t
}

const beBytesToBigInt = (bytes: Uint8Array): bigint => {
  let acc = 0n
  for (let i = 0; i < bytes.length; i++) {
    acc = (acc << 8n) | BigInt(bytes[i]!)
  }
  return acc
}

const bigIntToBeBytes32 = (value: bigint): Uint8Array => {
  const out = new Uint8Array(32)
  let v = value
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}

const P256_IDENTITY: P256ProjPoint = { x: 0n, y: 1n, z: 0n }
const P256_GENERATOR: P256ProjPoint = { x: P256_GX, y: P256_GY, z: 1n }

// Renes-Costello-Batina complete projective addition for a = -3 (matches coax/lib/crypto/p256.coax).
const p256AddPoint = (p: P256ProjPoint, q: P256ProjPoint): P256ProjPoint => {
  const x2 = p256ModP(p.x * q.x)
  const y2 = p256ModP(p.y * q.y)
  const z2 = p256ModP(p.z * q.z)
  const xy = p256ModP((p.x + p.y) * (q.x + q.y) - x2 - y2)
  const yz = p256ModP((p.y + p.z) * (q.y + q.z) - y2 - z2)
  const xz = p256ModP((p.x + p.z) * (q.x + q.z) - x2 - z2)
  const bzz3 = p256ModP(3n * (xz - p256ModP(P256_B * z2)))
  const yyMinus = p256ModP(y2 - bzz3)
  const yyPlus = p256ModP(y2 + bzz3)
  const z3 = p256ModP(3n * z2)
  const bxz3 = p256ModP(3n * (p256ModP(P256_B * xz) - z3 - x2))
  const x3Z3 = p256ModP(3n * x2 - z3)
  return {
    x: p256ModP(yyPlus * xy - yz * bxz3),
    y: p256ModP(yyPlus * yyMinus + x3Z3 * bxz3),
    z: p256ModP(yyMinus * yz + xy * x3Z3)
  }
}

const p256ScalarMul = (scalar: bigint, base: P256ProjPoint): P256ProjPoint => {
  let r0: P256ProjPoint = P256_IDENTITY
  let r1: P256ProjPoint = base
  for (let bit = 255; bit >= 0; bit--) {
    const b = (scalar >> BigInt(bit)) & 1n
    if (b === 1n) {
      r0 = p256AddPoint(r0, r1)
      r1 = p256AddPoint(r1, r1)
    } else {
      r1 = p256AddPoint(r0, r1)
      r0 = p256AddPoint(r0, r0)
    }
  }
  return r0
}

const p256DecodeUncompressed = (pk65: Uint8Array): P256ProjPoint | null => {
  if (pk65.length !== OA3E_P256_PK_BYTES || pk65[0] !== 0x04) return null
  const x = beBytesToBigInt(pk65.subarray(1, 33))
  const y = beBytesToBigInt(pk65.subarray(33, 65))
  if (x >= P256_P || y >= P256_P) return null
  const lhs = p256ModP(y * y)
  const rhs = p256ModP(p256ModP(p256ModP(x * x) * x) - 3n * x + P256_B)
  if (lhs !== rhs) return null
  return { x, y, z: 1n }
}

const p256EncodeUncompressed = (pt: P256ProjPoint): Uint8Array => {
  if (pt.z === 0n) {
    throw new Error("Cannot encode P-256 identity point")
  }
  const zInv = p256ModInvP(pt.z)
  const x = p256ModP(pt.x * zInv)
  const y = p256ModP(pt.y * zInv)
  const out = new Uint8Array(OA3E_P256_PK_BYTES)
  out[0] = 0x04
  out.set(bigIntToBeBytes32(x), 1)
  out.set(bigIntToBeBytes32(y), 33)
  return out
}

const parseP256Scalar = (sk32: Uint8Array): bigint => {
  if (sk32.length !== OA3E_P256_SK_BYTES) {
    throw new RangeError(`P-256 secret scalar must be 32 bytes (got ${sk32.length})`)
  }
  const d = beBytesToBigInt(sk32)
  if (d <= 0n || d >= P256_N) {
    throw new RangeError("P-256 secret scalar must be in [1, n - 1]")
  }
  return d
}

/** Validates a 65-byte uncompressed SEC1 NIST P-256 public key on the curve (rejecting identity/off-curve). */
export const isValidP256PublicKey = (pk65: Uint8Array): boolean =>
  p256DecodeUncompressed(pk65) !== null

/** Derives a 65-byte uncompressed SEC1 P-256 public key from a 32-byte big-endian scalar in [1, n - 1]. */
export const p256PublicFromSecret = (sk32: Uint8Array): Uint8Array => {
  const d = parseP256Scalar(sk32)
  return p256EncodeUncompressed(p256ScalarMul(d, P256_GENERATOR))
}

/** Generates a fresh ephemeral NIST P-256 keypair (32 B scalar + 65 B uncompressed SEC1 pubkey). */
export const p256GenerateKeyPair = (): {
  readonly secretKey: Uint8Array
  readonly publicKey: Uint8Array
} => {
  for (let attempt = 0; attempt < 64; attempt++) {
    const sk = randomBytes(OA3E_P256_SK_BYTES)
    const d = beBytesToBigInt(sk)
    if (d > 0n && d < P256_N) {
      return { secretKey: sk, publicKey: p256EncodeUncompressed(p256ScalarMul(d, P256_GENERATOR)) }
    }
    zeroizeBytes(sk)
  }
  throw new Error("Failed to sample valid P-256 secret scalar")
}

/** Computes raw 32-byte big-endian x-coordinate `z_hw = ECDH-P256(sk32, peerPk65)`. */
export const p256Ecdh = (sk32: Uint8Array, peerPk65: Uint8Array): Uint8Array => {
  const d = parseP256Scalar(sk32)
  const peer = p256DecodeUncompressed(peerPk65)
  if (!peer) {
    throw new Error("Invalid P-256 peer public key: expected 65-byte uncompressed SEC1 point on P-256")
  }
  const shared = p256ScalarMul(d, peer)
  if (shared.z === 0n) {
    throw new Error("P-256 ECDH produced identity point")
  }
  const zInv = p256ModInvP(shared.z)
  const x = p256ModP(shared.x * zInv)
  return bigIntToBeBytes32(x)
}

// ---------------------------------------------------------------------------
// OACI v1 Hardware-Bound PSK (0x0004), Subkey Derivation & Bucket Padding (RFC-002 §4.2, §5.3)
// ---------------------------------------------------------------------------

export interface OaciDerivedSubkeys {
  readonly kReq: Uint8Array // 32 B
  readonly kResp: Uint8Array // 32 B
  readonly kCommit: Uint8Array // 32 B
  readonly nRespPrefix: Uint8Array // 16 B
}

export const zeroizeOaciSubkeys = (subkeys: OaciDerivedSubkeys | undefined | null): void => {
  if (!subkeys) return
  zeroizeBytes(subkeys.kReq)
  zeroizeBytes(subkeys.kResp)
  zeroizeBytes(subkeys.kCommit)
  zeroizeBytes(subkeys.nRespPrefix)
}

/**
 * RFC-002 §4.2:
 * `transcript_hash = SHA3-256("openagents.oaci.th.v1\0" || oa3e_hdr || len64be(aad) || aad || rx_oa3e_pk || hw_psk_pk || eph_x25519 || mlkem_ct || eph_p256_pk)`
 */
export const computeOaciTranscriptHash = (input: {
  readonly headerBytes: Uint8Array
  readonly aad: Uint8Array | string
  readonly recipientPublicKey: Uint8Array
  readonly hwPskPublicKey?: Uint8Array | undefined
  readonly ephemeralX25519Pub: Uint8Array
  readonly mlkemCiphertext: Uint8Array
  readonly ephemeralP256Pub?: Uint8Array | undefined
}): Uint8Array => {
  if (input.headerBytes.length !== OA3E_HEADER_BYTES) {
    throw new RangeError(`OA3E header must be ${OA3E_HEADER_BYTES} bytes`)
  }
  const suiteId = readU16Be(input.headerBytes, 5)
  const suite = getOa3eSuiteSpec(suiteId)
  const flags = readU16Be(input.headerBytes, 35)
  if ((flags & ~OA3E_FLAGS_KNOWN_MASK) !== 0) {
    throw new Error(`Unknown OA3E flags bit set: 0x${flags.toString(16)}`)
  }
  const hasHwPsk = (flags & OA3E_FLAG_HW_PSK) !== 0
  const hwPskPk = input.hwPskPublicKey ?? new Uint8Array(0)
  const ephP256Pk = input.ephemeralP256Pub ?? new Uint8Array(0)

  if (hasHwPsk) {
    if (!isValidP256PublicKey(hwPskPk)) {
      throw new Error("OA3E_FLAG_HW_PSK requires a valid 65-byte uncompressed SEC1 hw_psk_pk on P-256")
    }
    if (!isValidP256PublicKey(ephP256Pk)) {
      throw new Error("OA3E_FLAG_HW_PSK requires a valid 65-byte uncompressed SEC1 eph_p256_pk on P-256")
    }
  } else if (hwPskPk.length !== 0 || ephP256Pk.length !== 0) {
    throw new Error("Non-HW-PSK OACI transcript forbids non-empty hw_psk_pk or eph_p256_pk")
  }

  if (input.recipientPublicKey.length !== suite.kemPublicKeyBytes) {
    throw new RangeError(
      `Invalid rx_oa3e_pk length: expected ${suite.kemPublicKeyBytes}, got ${input.recipientPublicKey.length}`
    )
  }
  if (input.ephemeralX25519Pub.length !== 32) {
    throw new RangeError(`Invalid eph_x25519 length: expected 32, got ${input.ephemeralX25519Pub.length}`)
  }
  const expectedCtBytes = suite.kemCapsuleBytes - 32
  if (input.mlkemCiphertext.length !== expectedCtBytes) {
    throw new RangeError(
      `Invalid mlkem_ct length: expected ${expectedCtBytes}, got ${input.mlkemCiphertext.length}`
    )
  }

  const aadBytes = normalizeAad(input.aad)
  const domain = concatBytes(utf8Encode("openagents.oaci.th.v1"), new Uint8Array([0]))
  return sha3_256(
    concatBytes(
      domain,
      input.headerBytes,
      writeU64Be(aadBytes.length),
      aadBytes,
      input.recipientPublicKey,
      hwPskPk,
      input.ephemeralX25519Pub,
      input.mlkemCiphertext,
      ephP256Pk
    )
  )
}

/**
 * RFC-002 §4.2:
 * `ss_master = BLAKE3-Keyed(key = transcript_hash, msg = "openagents.oaci.comb.v1" || pq_ss || x_ss || z_hw)`
 */
export const combineOaciMasterSecret = (input: {
  readonly transcriptHash: Uint8Array
  readonly mlkemSharedSecret: Uint8Array
  readonly x25519SharedSecret: Uint8Array
  readonly hwPskSharedSecret?: Uint8Array | undefined
  readonly requireHwPsk: boolean
}): Uint8Array => {
  if (input.transcriptHash.length !== 32) {
    throw new RangeError("transcript_hash must be 32 bytes")
  }
  if (input.mlkemSharedSecret.length !== 32 || input.x25519SharedSecret.length !== 32) {
    throw new RangeError("pq_ss and x_ss must each be 32 bytes")
  }
  const zHw = input.hwPskSharedSecret ?? new Uint8Array(0)
  if (input.requireHwPsk) {
    if (zHw.length !== OA3E_P256_SS_BYTES) {
      throw new Error(`OA3E_FLAG_HW_PSK requires 32-byte z_hw (got ${zHw.length})`)
    }
    if (constantTimeEqual(zHw, new Uint8Array(32))) {
      throw new Error("OA3E_FLAG_HW_PSK refuses all-zero z_hw")
    }
  } else if (zHw.length !== 0) {
    throw new Error("Non-HW-PSK OACI combiner forbids non-empty z_hw")
  }

  const msg = concatBytes(
    utf8Encode("openagents.oaci.comb.v1"),
    input.mlkemSharedSecret,
    input.x25519SharedSecret,
    zHw
  )
  try {
    return blake3Keyed(input.transcriptHash, msg, 32)
  } finally {
    zeroizeBytes(msg)
  }
}

/** RFC-002 §4.2: derives `K_req`, `K_resp`, `K_commit` (32 B each) and `N_resp_prefix` (16 B). */
export const deriveOaciSubkeys = (ssMaster32: Uint8Array): OaciDerivedSubkeys => {
  if (ssMaster32.length !== 32) {
    throw new RangeError(`ss_master must be 32 bytes (got ${ssMaster32.length})`)
  }
  return {
    kReq: blake3DeriveKey("openagents.oaci.req.v1", ssMaster32, 32),
    kResp: blake3DeriveKey("openagents.oaci.resp.v1", ssMaster32, 32),
    kCommit: blake3DeriveKey("openagents.oaci.commit.v1", ssMaster32, 32),
    nRespPrefix: blake3DeriveKey("openagents.oaci.resp-nonce.v1", ssMaster32, OA3E_OACI_NONCE_PREFIX_BYTES)
  }
}

/** Validates RFC-002 §5.3 deterministic OACI padding bucket size (256 B, 1024 B, or power-of-2 >= 256 KiB). */
export const isValidOaciPadBucket = (bucket: number): boolean => {
  if (!Number.isInteger(bucket) || bucket <= 0) return false
  if (bucket === OA3E_OACI_PAD_BUCKET_256 || bucket === OA3E_OACI_PAD_BUCKET_1024) return true
  return (
    bucket >= OA3E_OACI_PAD_BUCKET_256K &&
    bucket <= OA3E_OACI_PAD_BUCKET_MAX &&
    (bucket & (bucket - 1)) === 0
  )
}

/** Selects the smallest valid power-of-2 bulk bucket >= 256 KiB holding `4 + plaintextBytes`. */
export const selectOaciBulkPadBucket = (plaintextBytes: number): number => {
  if (!Number.isInteger(plaintextBytes) || plaintextBytes < 0) {
    throw new RangeError(`Invalid plaintext byte length: ${plaintextBytes}`)
  }
  const need = plaintextBytes + OA3E_OACI_PAD_PREFIX_BYTES
  let bucket: number = OA3E_OACI_PAD_BUCKET_256K
  while (bucket < need && bucket < OA3E_OACI_PAD_BUCKET_MAX) {
    bucket *= 2
  }
  if (bucket > OA3E_OACI_PAD_BUCKET_MAX) {
    throw new RangeError(`Payload exceeds max OACI bulk bucket (${OA3E_OACI_PAD_BUCKET_MAX} bytes)`)
  }
  return bucket
}

export const computeOaciPaddedLength = (realLen: number, bucket: number): number => {
  if (!Number.isInteger(realLen) || realLen < 0) {
    throw new RangeError(`Invalid OACI plaintext length: ${realLen}`)
  }
  if (!isValidOaciPadBucket(bucket)) {
    throw new RangeError(`Invalid OACI pad_bucket_bytes: ${bucket}`)
  }
  const need = realLen + OA3E_OACI_PAD_PREFIX_BYTES
  return Math.ceil(need / bucket) * bucket
}

/** RFC-002 §5.3: encodes `u32_be(real_len) || plaintext || zero_pad` to next multiple of `bucket`. */
export const padOaciChunk = (
  plaintext: Uint8Array,
  bucket: number = OA3E_OACI_PAD_BUCKET_256
): Uint8Array => {
  const paddedLen = computeOaciPaddedLength(plaintext.length, bucket)
  const out = new Uint8Array(paddedLen)
  out.set(writeU32Be(plaintext.length), 0)
  out.set(plaintext, OA3E_OACI_PAD_PREFIX_BYTES)
  return out
}

/**
 * RFC-002 §5.3: decodes deterministic OACI bucket padding fail-closed.
 * Rejects invalid bucket, non-multiple length, out-of-bounds or non-minimal `real_len`,
 * and any non-zero padding byte.
 */
export const unpadOaciChunk = (
  padded: Uint8Array,
  bucket: number = OA3E_OACI_PAD_BUCKET_256
): Uint8Array => {
  if (!isValidOaciPadBucket(bucket)) {
    throw new RangeError(`Invalid OACI pad_bucket_bytes: ${bucket}`)
  }
  if (padded.length < bucket || padded.length % bucket !== 0) {
    throw new Error(
      `OACI padded chunk length ${padded.length} is not a positive multiple of bucket ${bucket}`
    )
  }
  const realLen = readU32Be(padded, 0)
  if (realLen + OA3E_OACI_PAD_PREFIX_BYTES > padded.length) {
    throw new Error(
      `OACI padded chunk real_len=${realLen} exceeds padded chunk length ${padded.length}`
    )
  }
  const expectedPaddedLen = computeOaciPaddedLength(realLen, bucket)
  if (expectedPaddedLen !== padded.length) {
    throw new Error(
      `OACI padded chunk length ${padded.length} is non-canonical for real_len=${realLen} and bucket=${bucket}`
    )
  }
  let padOr = 0
  for (let i = OA3E_OACI_PAD_PREFIX_BYTES + realLen; i < padded.length; i++) {
    padOr |= padded[i]!
  }
  if (padOr !== 0) {
    throw new Error("OACI padded chunk contains non-zero padding bytes")
  }
  return padded.slice(OA3E_OACI_PAD_PREFIX_BYTES, OA3E_OACI_PAD_PREFIX_BYTES + realLen)
}

/** RFC-002 §5.3: `"OACI_RESP_V1" || request_id || be64(k) || u8(is_final)` */
export const buildOaciResponseChunkAad = (
  requestId: string | Uint8Array,
  chunkIndex: bigint | number,
  isFinal: boolean | number
): Uint8Array => {
  const ridBytes = typeof requestId === "string" ? utf8Encode(requestId) : requestId
  if (ridBytes.length === 0 || ridBytes.length > OA3E_OACI_MAX_REQUEST_ID_BYTES) {
    throw new RangeError(
      `OACI request_id must be 1..${OA3E_OACI_MAX_REQUEST_ID_BYTES} UTF-8 bytes (got ${ridBytes.length})`
    )
  }
  return concatBytes(
    utf8Encode("OACI_RESP_V1"),
    ridBytes,
    writeU64Be(chunkIndex),
    new Uint8Array([isFinal ? 1 : 0])
  )
}

/** RFC-002 §5.3: 24-byte response chunk nonce `N_resp_prefix(16) || be64(k)` */
export const buildOaciResponseChunkNonce = (
  nRespPrefix16: Uint8Array,
  chunkIndex: bigint | number
): Uint8Array => {
  if (nRespPrefix16.length !== OA3E_OACI_NONCE_PREFIX_BYTES) {
    throw new RangeError(
      `OACI N_resp_prefix must be ${OA3E_OACI_NONCE_PREFIX_BYTES} bytes (got ${nRespPrefix16.length})`
    )
  }
  return concatBytes(nRespPrefix16, writeU64Be(chunkIndex))
}

export const sealOaciResponseChunk = (input: {
  readonly kResp32: Uint8Array
  readonly nRespPrefix16: Uint8Array
  readonly requestId: string | Uint8Array
  readonly chunkIndex: bigint | number
  readonly isFinal: boolean | number
  readonly paddedPlaintext: Uint8Array
}): {
  readonly nonce: Uint8Array
  readonly ciphertextWithTag: Uint8Array
  readonly frame: Uint8Array
} => {
  if (input.kResp32.length !== 32) {
    throw new RangeError(`OACI K_resp must be 32 bytes (got ${input.kResp32.length})`)
  }
  const nonce = buildOaciResponseChunkNonce(input.nRespPrefix16, input.chunkIndex)
  const aad = buildOaciResponseChunkAad(input.requestId, input.chunkIndex, input.isFinal)
  const ciphertextWithTag = xchacha20Poly1305Seal(input.kResp32, nonce, aad, input.paddedPlaintext)
  return {
    nonce,
    ciphertextWithTag,
    frame: concatBytes(nonce, ciphertextWithTag)
  }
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
  if (input.kResp32.length !== 32) {
    throw new RangeError(`OACI K_resp must be 32 bytes (got ${input.kResp32.length})`)
  }
  const expectedNonce = buildOaciResponseChunkNonce(input.nRespPrefix16, input.chunkIndex)
  const aad = buildOaciResponseChunkAad(input.requestId, input.chunkIndex, input.isFinal)
  let ctWithTag: Uint8Array
  if (input.frame !== undefined) {
    if (input.frame.length < 24 + OA3E_AEAD_TAG_BYTES) {
      throw new Error("OACI response frame truncated: shorter than 24-byte nonce + 16-byte tag")
    }
    const frameNonce = input.frame.subarray(0, 24)
    if (!constantTimeEqual(frameNonce, expectedNonce)) {
      throw new Error("OACI response frame nonce mismatch against N_resp_prefix || be64(k)")
    }
    ctWithTag = input.frame.subarray(24)
  } else if (input.ciphertextWithTag !== undefined) {
    ctWithTag = input.ciphertextWithTag
  } else {
    throw new Error("openOaciResponseChunk requires either frame or ciphertextWithTag")
  }
  return xchacha20Poly1305Open(input.kResp32, expectedNonce, aad, ctWithTag)
}

// ---------------------------------------------------------------------------
// Full OA3E + OACI HW-PSK (0x0004) Seal & Open (Zero .wasm, Coax Bit-Exact)
// ---------------------------------------------------------------------------

const pureTsKemEncapsRaw = (
  algorithm: Oa3eKemAlgorithm,
  recipientPublicKey: Uint8Array,
  ephemeralSeed64?: Uint8Array
): HybridKemRawEncapResult => {
  const level: MlKemLevel = algorithm === "x25519-ml-kem-1024" ? 1024 : 768
  const expectedPub = level === 1024 ? 32 + 1568 : 32 + 1184
  if (recipientPublicKey.length !== expectedPub) {
    throw new RangeError(
      `Invalid ${algorithm} public key length: expected ${expectedPub}, got ${recipientPublicKey.length}`
    )
  }
  if (ephemeralSeed64 !== undefined && ephemeralSeed64.length !== 64) {
    throw new RangeError(`ephemeralSeed64 must be 64 bytes (got ${ephemeralSeed64.length})`)
  }
  const xRecipPub = recipientPublicKey.subarray(0, 32)
  const pqRecipPub = recipientPublicKey.subarray(32)
  const xEphSk = ephemeralSeed64 ? ephemeralSeed64.slice(0, 32) : randomBytes(32)
  try {
    const xEphPub = x25519PublicFromSecret(xEphSk)
    const xSs = x25519Ecdh(xEphSk, xRecipPub)
    const pqEnc = ephemeralSeed64
      ? mlkemEncapsInternal(level, pqRecipPub, ephemeralSeed64.subarray(32, 64))
      : mlkemEncaps(level, pqRecipPub)
    return {
      capsule: concatBytes(xEphPub, pqEnc.ciphertext),
      x25519SharedSecret: xSs,
      mlkemSharedSecret: pqEnc.sharedSecret
    }
  } finally {
    zeroizeBytes(xEphSk)
  }
}

const decodeRawOrProviderKemSk = (
  algorithm: Oa3eKemAlgorithm,
  recipientKeyPair?: HybridKemKeyPair,
  recipientSecretKeyRaw?: Uint8Array
): { readonly xSk: Uint8Array; readonly pqDk: Uint8Array; readonly rxPub: Uint8Array } => {
  const level: MlKemLevel = algorithm === "x25519-ml-kem-1024" ? 1024 : 768
  const expectedDk = level === 1024 ? 3168 : 2400
  const ekOffset = level === 1024 ? 1536 : 1152
  const ekLen = level === 1024 ? 1568 : 1184

  if (recipientSecretKeyRaw !== undefined) {
    if (recipientSecretKeyRaw.length !== 32 + expectedDk) {
      throw new RangeError(
        `Invalid raw ${algorithm} secret key length: expected ${32 + expectedDk}, got ${recipientSecretKeyRaw.length}`
      )
    }
    const xSk = recipientSecretKeyRaw.subarray(0, 32)
    const pqDk = recipientSecretKeyRaw.subarray(32)
    const rxPub = concatBytes(x25519PublicFromSecret(xSk), pqDk.subarray(ekOffset, ekOffset + ekLen))
    return { xSk, pqDk, rxPub }
  }
  if (!recipientKeyPair) {
    throw new Error("OA3E HW-PSK open requires recipientKeyPair or recipientSecretKeyRaw")
  }
  if (recipientKeyPair.algorithm !== algorithm) {
    throw new Error(
      `Recipient KEM algorithm ${recipientKeyPair.algorithm} does not match suite ${algorithm}`
    )
  }
  const encoded = recipientKeyPair.secretKey
  if (encoded.length < 8) {
    throw new Error("Malformed recipient hybrid secret key encoding")
  }
  const lenA = readU32Be(encoded, 0)
  const startB = 4 + lenA
  if (startB + 4 > encoded.length) {
    throw new Error("Malformed recipient hybrid secret key encoding (part A truncated)")
  }
  const lenB = readU32Be(encoded, startB)
  if (startB + 4 + lenB !== encoded.length || lenA !== 32 || lenB !== expectedDk) {
    throw new Error("Malformed recipient hybrid secret key encoding (expected raw browser keypair or pass provider with decapsulateRaw)")
  }
  return {
    xSk: encoded.subarray(4, 4 + lenA),
    pqDk: encoded.subarray(startB + 4, startB + 4 + lenB),
    rxPub: recipientKeyPair.publicKey
  }
}

export interface SealOa3eHwPskOptions {
  readonly suiteId?:
    | typeof OA3E_SUITE_MLKEM768_XCHACHA20
    | typeof OA3E_SUITE_MLKEM1024_XCHACHA20
    | undefined
  readonly epochId?: bigint | number | undefined
  readonly objectId?: Uint8Array | undefined
  readonly chunkSize?: number | undefined
  readonly aad?: Uint8Array | string | undefined
  readonly recipientPublicKey: Uint8Array
  /** 65-byte uncompressed SEC1 P-256 hardware PSK public key (mandatory when `useHwPsk !== false`). */
  readonly hwPskPublicKey?: Uint8Array | undefined
  /** Set `false` ONLY for Tier 1 (`open`) endpoints without HW-PSK (`flags & 0x0004 == 0`). Defaults to `true`. */
  readonly useHwPsk?: boolean | undefined
  /** Optional deterministic 64-byte KEM seed (`eph_x25519_sk[32] || mlkem_m[32]`) for KAT parity. */
  readonly ephemeralKemSeed64?: Uint8Array | undefined
  /** Optional deterministic 32-byte ephemeral P-256 scalar for KAT parity. */
  readonly ephemeralP256SecretKey?: Uint8Array | undefined
  readonly senderSigKeyPair?: HybridSigKeyPair | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface SealOa3eHwPskResult {
  readonly envelope: Uint8Array
  readonly headerBytes: Uint8Array
  readonly headerHash: Uint8Array
  readonly commitTag: Uint8Array
  readonly recipientEntry: Uint8Array
  readonly transcriptHash: Uint8Array
  readonly subkeys: OaciDerivedSubkeys
  readonly ephemeralP256PublicKey: Uint8Array | null
}

export interface OpenOa3eHwPskOptions {
  readonly aad?: Uint8Array | string | undefined
  readonly recipientKeyPair?: HybridKemKeyPair | undefined
  /** Coax-compatible raw secret key (`x25519_sk[32] || mlkem_dk`). */
  readonly recipientSecretKeyRaw?: Uint8Array | undefined
  /** 65-byte uncompressed SEC1 P-256 hardware PSK public key (mandatory when `OA3E_FLAG_HW_PSK` is set). */
  readonly hwPskPublicKey?: Uint8Array | undefined
  /** Hardware-computed 32-byte `z_hw = ECDH-P256(hw_psk_sk, eph_p256_pk)`. */
  readonly hwPskSharedSecret?: Uint8Array | undefined
  /** Software 32-byte `hw_psk_sk` (used to compute `z_hw` locally if `hwPskSharedSecret` is omitted). */
  readonly hwPskSecretKey?: Uint8Array | undefined
  readonly senderSigPublicKey?: Uint8Array | undefined
  readonly requireSenderSignature?: boolean | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface OpenOa3eHwPskResult extends OpenOa3eResult {
  readonly transcriptHash: Uint8Array
  readonly subkeys: OaciDerivedSubkeys
}

/**
 * Seals an `OA3E` request envelope under RFC-002 §4.2 (`OA3E_FLAG_HW_PSK = 0x0004` by default,
 * or Tier-1 direct-session OACI mode when `useHwPsk: false`).
 * Bit-for-bit compatible with `runtime/crypto/pqc_envelope_v3.coax` with zero `.wasm`.
 */
export const sealOa3eHwPsk = (
  plaintext: Uint8Array,
  options: SealOa3eHwPskOptions
): SealOa3eHwPskResult => {
  const suiteId = options.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  if (suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 && suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20) {
    throw new Error(
      `OACI OA3E requires XChaCha20-Poly1305 suite 0x0201 or 0x0202 (got 0x${Number(suiteId).toString(16)})`
    )
  }
  const suite = getOa3eSuiteSpec(suiteId)
  const useHwPsk = options.useHwPsk !== false
  const epochId = BigInt(options.epochId ?? 1)
  const objectId = options.objectId ? new Uint8Array(options.objectId) : randomBytes(16)
  if (objectId.length !== 16) {
    throw new RangeError(`OA3E objectId must be 16 bytes (got ${objectId.length})`)
  }
  const chunkSize = options.chunkSize ?? OA3E_MIN_CHUNK_SIZE
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < OA3E_MIN_CHUNK_SIZE ||
    chunkSize > OA3E_MAX_CHUNK_SIZE
  ) {
    throw new RangeError(
      `OA3E chunkSize must be an integer in ${OA3E_MIN_CHUNK_SIZE}..${OA3E_MAX_CHUNK_SIZE}`
    )
  }
  if (options.recipientPublicKey.length !== suite.kemPublicKeyBytes) {
    throw new RangeError(
      `Recipient KEM public key must be ${suite.kemPublicKeyBytes} bytes for ${suite.kem} (got ${options.recipientPublicKey.length})`
    )
  }
  const hasSig = options.senderSigKeyPair !== undefined
  if (hasSig && options.senderSigKeyPair!.algorithm !== suite.sig) {
    throw new Error(
      `Sender signature key algorithm ${options.senderSigKeyPair!.algorithm} does not match suite ${suite.sig}`
    )
  }

  let ephP256Pk: Uint8Array | null = null
  let zHw: Uint8Array | undefined = undefined
  if (useHwPsk) {
    if (!options.hwPskPublicKey || !isValidP256PublicKey(options.hwPskPublicKey)) {
      throw new Error("OA3E_FLAG_HW_PSK requires a valid 65-byte uncompressed SEC1 hwPskPublicKey on P-256")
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

  const flags = (hasSig ? OA3E_FLAG_PQ_SENDER_SIG : 0) | (useHwPsk ? OA3E_FLAG_HW_PSK : 0)
  const headerBytes = encodeOa3eHeader({
    suiteId,
    epochId,
    objectId,
    chunkSize,
    flags,
    recipientCount: 1
  })

  const rawEnc =
    options.provider?.encapsulateRaw && options.ephemeralKemSeed64 === undefined
      ? options.provider.encapsulateRaw(suite.kem, options.recipientPublicKey)
      : pureTsKemEncapsRaw(suite.kem, options.recipientPublicKey, options.ephemeralKemSeed64)

  const kid = computeOa3eKeyId(options.recipientPublicKey)
  const ephX25519 = rawEnc.capsule.subarray(0, 32)
  const mlkemCt = rawEnc.capsule.subarray(32)
  const recipientEntry = useHwPsk
    ? concatBytes(kid, rawEnc.capsule, ephP256Pk!)
    : concatBytes(kid, rawEnc.capsule, new Uint8Array(OA3E_WRAPPED_DEK_BYTES))

  const aadBytes = normalizeAad(options.aad)
  let ssMaster: Uint8Array | undefined
  try {
    const transcriptHash = computeOaciTranscriptHash({
      headerBytes,
      aad: aadBytes,
      recipientPublicKey: options.recipientPublicKey,
      hwPskPublicKey: useHwPsk ? options.hwPskPublicKey : undefined,
      ephemeralX25519Pub: ephX25519,
      mlkemCiphertext: mlkemCt,
      ephemeralP256Pub: useHwPsk ? ephP256Pk! : undefined
    })
    ssMaster = combineOaciMasterSecret({
      transcriptHash,
      mlkemSharedSecret: rawEnc.mlkemSharedSecret,
      x25519SharedSecret: rawEnc.x25519SharedSecret,
      hwPskSharedSecret: zHw,
      requireHwPsk: useHwPsk
    })
    const subkeys = deriveOaciSubkeys(ssMaster)
    const headerHash = computeHeaderHash(headerBytes, recipientEntry)
    const commitTag = computeCommitTag(subkeys.kCommit, headerHash)
    const callerAadHash = blake3Hash(aadBytes, 32)

    const chunkParts: Array<Uint8Array> = []
    const chunkTags: Array<Uint8Array> = []
    const totalChunks = plaintext.length === 0 ? 1 : Math.ceil(plaintext.length / chunkSize)
    for (let k = 0; k < totalChunks; k++) {
      const start = k * chunkSize
      const end = Math.min(plaintext.length, start + chunkSize)
      const ptChunk = plaintext.subarray(start, end)
      const isFinal = k === totalChunks - 1 ? 1 : 0
      const chunkIndex = BigInt(k)
      const chunkKey = deriveChunkKey(subkeys.kReq, headerHash, chunkIndex, isFinal)
      const chunkAad = buildChunkAad(headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        const ctChunk = sealChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ptChunk)
        chunkParts.push(ctChunk)
        chunkTags.push(ctChunk.subarray(ctChunk.length - OA3E_AEAD_TAG_BYTES))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    const parts: Array<Uint8Array> = [headerBytes, recipientEntry, commitTag, ...chunkParts]
    if (hasSig) {
      const provider = requireProvider(options.provider)
      const sigKp = options.senderSigKeyPair!
      const senderKid = computeOa3eKeyId(sigKp.publicKey)
      const transcript = buildSignatureTranscript(headerHash, commitTag, chunkTags)
      const sig = provider.signHybrid(suite.sig, sigKp.secretKey, transcript)
      if (sig.ed25519Sig.length !== suite.ed25519SigBytes || sig.mldsaSig.length !== suite.mldsaSigBytes) {
        throw new Error(`Provider ${provider.name} returned invalid hybrid signature sizes`)
      }
      parts.push(senderKid, sig.ed25519Sig, sig.mldsaSig)
    }

    return {
      envelope: concatBytes(...parts),
      headerBytes,
      headerHash,
      commitTag,
      recipientEntry,
      transcriptHash,
      subkeys,
      ephemeralP256PublicKey: ephP256Pk
    }
  } finally {
    zeroizeBytes(rawEnc.x25519SharedSecret)
    zeroizeBytes(rawEnc.mlkemSharedSecret)
    zeroizeBytes(zHw)
    zeroizeBytes(ssMaster)
  }
}

/**
 * Opens an `OA3E` envelope sealed with `sealOa3eHwPsk` (supports both `OA3E_FLAG_HW_PSK = 0x0004`
 * and Tier-1 direct-session OACI mode). Verifies `commitTag` under `K_commit` BEFORE decrypting any chunk.
 */
export const openOa3eHwPsk = (
  envelope: Uint8Array,
  options: OpenOa3eHwPskOptions
): OpenOa3eHwPskResult => {
  const header = inspectOa3eHeader(envelope)
  const { suite } = header
  if (
    header.suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
    header.suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20
  ) {
    throw new Error(
      `OACI OA3E requires suite 0x0201 or 0x0202 (got 0x${header.suiteId.toString(16)})`
    )
  }
  if (header.recipientCount !== 1) {
    throw new Error(`OACI OA3E requires n_recipients=1 (got ${header.recipientCount})`)
  }
  if (options.requireSenderSignature && !header.hasSenderSignature) {
    throw new Error("OA3E envelope missing required PQ sender signature")
  }

  const entry = header.recipients[0]!
  const ephX25519 = entry.kemCapsule.subarray(0, 32)
  const mlkemCt = entry.kemCapsule.subarray(32)

  let zHw: Uint8Array | undefined
  let shouldZeroizeZHw = false
  if (header.hasHwPsk) {
    if (!options.hwPskPublicKey || !isValidP256PublicKey(options.hwPskPublicKey)) {
      throw new Error("OA3E_FLAG_HW_PSK open requires a valid 65-byte uncompressed SEC1 hwPskPublicKey")
    }
    if (!entry.ephP256Pk || !isValidP256PublicKey(entry.ephP256Pk)) {
      throw new Error("OA3E_FLAG_HW_PSK envelope missing valid eph_p256_pk")
    }
    if (options.hwPskSharedSecret !== undefined) {
      if (options.hwPskSharedSecret.length !== OA3E_P256_SS_BYTES) {
        throw new Error(
          `OA3E_FLAG_HW_PSK requires 32-byte hwPskSharedSecret (got ${options.hwPskSharedSecret.length})`
        )
      }
      zHw = options.hwPskSharedSecret
    } else if (options.hwPskSecretKey !== undefined) {
      zHw = p256Ecdh(options.hwPskSecretKey, entry.ephP256Pk)
      shouldZeroizeZHw = true
    } else {
      throw new Error(
        "OA3E_FLAG_HW_PSK open requires hwPskSharedSecret (from SE/TPM2/TEE) or hwPskSecretKey"
      )
    }
  }

  let rxPub: Uint8Array
  let xSs: Uint8Array
  let pqSs: Uint8Array
  if (
    options.provider?.decapsulateRaw &&
    options.recipientKeyPair !== undefined &&
    options.recipientSecretKeyRaw === undefined
  ) {
    rxPub = options.recipientKeyPair.publicKey
    const expectedKid = computeOa3eKeyId(rxPub)
    if (!constantTimeEqual(expectedKid, entry.recipientKid)) {
      throw new Error("OA3E HW-PSK open failed: recipient key ID mismatch")
    }
    const rawDec = options.provider.decapsulateRaw(
      suite.kem,
      options.recipientKeyPair.secretKey,
      entry.kemCapsule
    )
    xSs = rawDec.x25519SharedSecret
    pqSs = rawDec.mlkemSharedSecret
  } else {
    const decoded = decodeRawOrProviderKemSk(
      suite.kem,
      options.recipientKeyPair,
      options.recipientSecretKeyRaw
    )
    rxPub = decoded.rxPub
    const expectedKid = computeOa3eKeyId(rxPub)
    if (!constantTimeEqual(expectedKid, entry.recipientKid)) {
      throw new Error("OA3E HW-PSK open failed: recipient key ID mismatch")
    }
    const level: MlKemLevel = suite.kem === "x25519-ml-kem-1024" ? 1024 : 768
    xSs = x25519Ecdh(decoded.xSk, ephX25519)
    pqSs = mlkemDecapsInternal(level, decoded.pqDk, mlkemCt)
  }

  const aadBytes = normalizeAad(options.aad)
  let ssMaster: Uint8Array | undefined
  try {
    const transcriptHash = computeOaciTranscriptHash({
      headerBytes: header.headerBytes,
      aad: aadBytes,
      recipientPublicKey: rxPub,
      hwPskPublicKey: header.hasHwPsk ? options.hwPskPublicKey : undefined,
      ephemeralX25519Pub: ephX25519,
      mlkemCiphertext: mlkemCt,
      ephemeralP256Pub: header.hasHwPsk ? entry.ephP256Pk : undefined
    })
    ssMaster = combineOaciMasterSecret({
      transcriptHash,
      mlkemSharedSecret: pqSs,
      x25519SharedSecret: xSs,
      hwPskSharedSecret: zHw,
      requireHwPsk: header.hasHwPsk
    })
    const subkeys = deriveOaciSubkeys(ssMaster)

    // Verify 32-byte key-commitment tag under K_commit BEFORE decrypting any chunk
    const expectedCommit = computeCommitTag(subkeys.kCommit, header.headerHash)
    if (!constantTimeEqual(header.commitTag, expectedCommit)) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E HW-PSK key commitment verification failed (wrong z_hw, AAD, or key)")
    }

    const streamEnd = header.hasSenderSignature
      ? envelope.length - suite.sigTrailerBytes
      : envelope.length
    if (streamEnd < header.streamOffset + OA3E_AEAD_TAG_BYTES) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E envelope truncated in chunk stream")
    }

    const streamBytes = envelope.subarray(header.streamOffset, streamEnd)
    const stride = header.chunkSize + OA3E_AEAD_TAG_BYTES
    const chunkCount = Math.ceil(streamBytes.length / stride)
    if (chunkCount === 0) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E envelope contains zero chunks")
    }
    const lastChunkLen = streamBytes.length - (chunkCount - 1) * stride
    if (lastChunkLen < OA3E_AEAD_TAG_BYTES) {
      zeroizeOaciSubkeys(subkeys)
      throw new Error("OA3E final chunk shorter than 16-byte AEAD authentication tag")
    }

    const chunkTags: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cEnd = Math.min(streamBytes.length, (k + 1) * stride)
      chunkTags.push(streamBytes.subarray(cEnd - OA3E_AEAD_TAG_BYTES, cEnd))
    }

    let senderVerified = false
    let senderKid: Uint8Array | null = null
    if (header.hasSenderSignature) {
      const sigStart = streamEnd
      senderKid = envelope.slice(sigStart, sigStart + OA3E_KID_BYTES)
      const ed25519Sig = envelope.subarray(
        sigStart + OA3E_KID_BYTES,
        sigStart + OA3E_KID_BYTES + suite.ed25519SigBytes
      )
      const mldsaSig = envelope.subarray(
        sigStart + OA3E_KID_BYTES + suite.ed25519SigBytes,
        envelope.length
      )
      if (options.senderSigPublicKey !== undefined) {
        const expectedSenderKid = computeOa3eKeyId(options.senderSigPublicKey)
        if (!constantTimeEqual(senderKid, expectedSenderKid)) {
          zeroizeOaciSubkeys(subkeys)
          throw new Error("OA3E sender signature verification failed: sender_kid mismatch")
        }
        const provider = requireProvider(options.provider)
        const transcript = buildSignatureTranscript(header.headerHash, header.commitTag, chunkTags)
        const valid = provider.verifyHybrid(suite.sig, options.senderSigPublicKey, transcript, {
          ed25519Sig,
          mldsaSig
        })
        if (!valid) {
          zeroizeOaciSubkeys(subkeys)
          throw new Error("OA3E hybrid Ed25519 + ML-DSA sender signature verification failed")
        }
        senderVerified = true
      } else if (options.requireSenderSignature) {
        zeroizeOaciSubkeys(subkeys)
        throw new Error("OA3E requireSenderSignature=true requires senderSigPublicKey")
      }
    }

    const callerAadHash = blake3Hash(aadBytes, 32)
    const plainChunks: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cStart = k * stride
      const cEnd = Math.min(streamBytes.length, cStart + stride)
      const ctChunk = streamBytes.subarray(cStart, cEnd)
      const isFinal = k === chunkCount - 1 ? 1 : 0
      const chunkIndex = BigInt(k)
      const chunkKey = deriveChunkKey(subkeys.kReq, header.headerHash, chunkIndex, isFinal)
      const chunkAad = buildChunkAad(header.headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        plainChunks.push(openChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ctChunk))
      } catch (err) {
        zeroizeOaciSubkeys(subkeys)
        throw err
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    return {
      plaintext: concatBytes(...plainChunks),
      header,
      senderVerified,
      senderKid,
      chunkCount,
      transcriptHash,
      subkeys
    }
  } finally {
    zeroizeBytes(xSs)
    zeroizeBytes(pqSs)
    zeroizeBytes(ssMaster)
    if (shouldZeroizeZHw) zeroizeBytes(zHw)
  }
}

export {
  aes256GcmOpen,
  aes256GcmSeal,
  base64ToBytes,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  bytesToBase64,
  chacha20Poly1305Open,
  chacha20Poly1305Seal,
  constantTimeEqual,
  hChaCha20,
  hkdfSha256,
  hmacSha256,
  randomBytes,
  sha3_256,
  xchacha20Poly1305Open,
  xchacha20Poly1305Seal,
  zeroizeBytes
} from "./e2ee-v3-primitives.ts"
