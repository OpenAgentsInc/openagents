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
  readonly wrappedDek: Uint8Array // 48 B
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
  readonly provider?: Oa3eCryptoProvider | undefined
}

export interface OpenOa3eOptions {
  readonly aad?: Uint8Array | string | undefined
  /** Required when `flags.bit1 = 1` (epoch-derived DEK mode), unless `directDek` is supplied. */
  readonly epochBaseKey?: Uint8Array | undefined
  /** Pre-derived 32-byte DEK when opening a `flags.bit1 = 1`, `n_recipients = 0` envelope directly. */
  readonly directDek?: Uint8Array | undefined
  /** Required when `flags.bit1 = 0` (multi-recipient KEM wrap mode). */
  readonly recipientKeyPair?: HybridKemKeyPair | undefined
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
  if ((flags & ~(OA3E_FLAG_PQ_SENDER_SIG | OA3E_FLAG_EPOCH_DERIVED_DEK)) !== 0) {
    throw new Error(`Unknown OA3E flags bit set: 0x${flags.toString(16)}`)
  }
  const hasSenderSignature = (flags & OA3E_FLAG_PQ_SENDER_SIG) !== 0
  const isEpochDerivedDek = (flags & OA3E_FLAG_EPOCH_DERIVED_DEK) !== 0
  const recipientCount = readU16Be(envelope, 37)

  if (isEpochDerivedDek && recipientCount !== 0) {
    throw new Error("OA3E invalid header: n_recipients must be 0 when epoch_derived_dek flag is set")
  }
  if (!isEpochDerivedDek && (recipientCount < 1 || recipientCount > OA3E_MAX_RECIPIENTS)) {
    throw new Error(
      `OA3E invalid header: n_recipients=${recipientCount} (must be 1..${OA3E_MAX_RECIPIENTS})`
    )
  }

  const entrySize = OA3E_KID_BYTES + suite.kemCapsuleBytes + OA3E_WRAPPED_DEK_BYTES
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
    const wrappedDek = envelope.slice(pos, pos + OA3E_WRAPPED_DEK_BYTES)
    pos += OA3E_WRAPPED_DEK_BYTES
    recipients.push({ recipientKid, kemCapsule, wrappedDek })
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
