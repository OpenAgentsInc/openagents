/**
 * Core suites, key derivation, NIST P-256 ECDH, chunk AEAD, and header parsing
 * for `openagents.e2ee.v3` (`OA3E`).
 *
 * Extracted from `e2ee-v3.ts` (#14593) to keep modules focused and strictly acyclic.
 */

import {
  aes256GcmOpen,
  aes256GcmSeal,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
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
export const OA3E_FLAG_HW_PSK = 0x0004 as const
export const OA3E_FLAG_HASH_SENDER_SIG = 0x0008 as const
export const OA3E_FLAG_OOB_PSK = 0x0010 as const
export const OA3E_FLAG_PACED_STREAM = 0x0020 as const
export const OA3E_FLAGS_KNOWN_MASK = 0x003f as const

export const OA3E_HASH_SIG_SLH_DSA = 0x01 as const
export const OA3E_HASH_SIG_SHRINCS = 0x02 as const
export type Oa3eHashSigAlg = typeof OA3E_HASH_SIG_SLH_DSA | typeof OA3E_HASH_SIG_SHRINCS

// Shared RFC-003 cryptographic family bitmask (Coax / Psionic / OpenAgents).
export const CRYPTO_FAMILY_CLASSICAL_ECC = 0x01 as const
export const CRYPTO_FAMILY_STRUCTURED_LATTICE = 0x02 as const
export const CRYPTO_FAMILY_UNSTRUCTURED_LATTICE = 0x04 as const
export const CRYPTO_FAMILY_CODE_BASED = 0x08 as const
export const CRYPTO_FAMILY_HASH_SYMMETRIC = 0x10 as const
export const CRYPTO_FAMILY_PQ_MASK = 0x0e as const
export const CRYPTO_FAMILY_KNOWN_MASK = 0x1f as const

// Multi-KEM combiner constants (`vendor/coax/coax/lib/crypto/multi_kem.coax`, RFC-003 §3).
export const MULTI_KEM_DOMAIN = "oa.multikem.v1" as const
export const MULTI_KEM_SUITE_MLKEM1024_FRODO1344 = 0x0101 as const
export const MULTI_KEM_SUITE_MLKEM1024_HQC256 = 0x0102 as const
export const MULTI_KEM_SUITE_ORTHOGONAL_FULL = 0x0103 as const
export const MULTI_KEM_SUITE_NONLATTICE_HQC256_PSK = 0x0104 as const

// OA3E #authority suite admission verdicts (`runtime/crypto/pqc_envelope_v3.coax`).
export const OA3E_ADMIT_ALLOW = 0 as const
export const OA3E_ADMIT_DENY_UNKNOWN_SUITE = 1 as const
export const OA3E_ADMIT_DENY_UNKNOWN_FLAGS = 2 as const
export const OA3E_ADMIT_DENY_BANNED_FAMILY = 3 as const
export const OA3E_ADMIT_DENY_NOT_ORTHOGONAL = 4 as const
export const OA3E_ADMIT_DENY_NO_HASH_SIG = 5 as const

// Convex sync-egress-gate #authority crypto-family verdicts (`runtime/convex-sync/sync-egress-gate.coax`).
export const CXS_CRYPTO_ALLOW = 0 as const
export const CXS_CRYPTO_DENY_BANNED_FAMILY = 1 as const
export const CXS_CRYPTO_DENY_NOT_ORTHOGONAL = 2 as const
export const CXS_CRYPTO_DENY_NO_HASH_ROOT = 3 as const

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
export const OA3E_SUITE_MLKEM1024_XCHACHA20 = 0x0202 as const // CNSA 2.0 Level-5 structured default
export const OA3E_SUITE_MLKEM768_AES256GCM = 0x0203 as const
export const OA3E_SUITE_ORTHOGONAL_XCP = 0x0301 as const // RFC-003 Orthogonal PQ suite

export type Oa3eSuiteId =
  | typeof OA3E_SUITE_MLKEM768_XCHACHA20
  | typeof OA3E_SUITE_MLKEM1024_XCHACHA20
  | typeof OA3E_SUITE_MLKEM768_AES256GCM
  | typeof OA3E_SUITE_ORTHOGONAL_XCP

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
  },
  [OA3E_SUITE_ORTHOGONAL_XCP]: {
    suiteId: OA3E_SUITE_ORTHOGONAL_XCP,
    name: "X25519+ML-KEM-1024+HQC-256+XChaCha20-Poly1305-CTX (RFC-003 Orthogonal)",
    kem: "x25519-ml-kem-1024",
    sig: "ed25519-ml-dsa-87",
    aead: "xchacha20-poly1305",
    kemPublicKeyBytes: 32 + 1568, // base hybrid pk (0x0301 recipient entries are self-delimiting)
    kemCapsuleBytes: 32 + 1568,
    ed25519SigBytes: 64,
    mldsaSigBytes: 4627,
    sigTrailerBytes: OA3E_KID_BYTES + 64 + 4627
  }
}

export const getOa3eSuiteSpec = (suiteId: number): Oa3eSuiteSpec => {
  if (
    suiteId === OA3E_SUITE_MLKEM768_XCHACHA20 ||
    suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ||
    suiteId === OA3E_SUITE_MLKEM768_AES256GCM ||
    suiteId === OA3E_SUITE_ORTHOGONAL_XCP
  ) {
    return OA3E_SUITES[suiteId]
  }
  throw new Error(`Unsupported OA3E suite_id: 0x${suiteId.toString(16)}`)
}

/** Recommended OA3E default suite: 0x0202 (ML-KEM-1024 Level-5) or 0x0301 (Orthogonal PQ). */
export const getRecommendedOa3eSuite = (requireOrthogonal = false): Oa3eSuiteId =>
  requireOrthogonal ? OA3E_SUITE_ORTHOGONAL_XCP : OA3E_SUITE_MLKEM1024_XCHACHA20

const multiKemSuiteFamilies = (suiteId: number): number => {
  if (suiteId === MULTI_KEM_SUITE_MLKEM1024_FRODO1344) {
    return (
      CRYPTO_FAMILY_CLASSICAL_ECC |
      CRYPTO_FAMILY_STRUCTURED_LATTICE |
      CRYPTO_FAMILY_UNSTRUCTURED_LATTICE
    )
  }
  if (suiteId === MULTI_KEM_SUITE_MLKEM1024_HQC256) {
    return (
      CRYPTO_FAMILY_CLASSICAL_ECC |
      CRYPTO_FAMILY_STRUCTURED_LATTICE |
      CRYPTO_FAMILY_CODE_BASED
    )
  }
  if (suiteId === MULTI_KEM_SUITE_ORTHOGONAL_FULL) {
    return (
      CRYPTO_FAMILY_CLASSICAL_ECC |
      CRYPTO_FAMILY_STRUCTURED_LATTICE |
      CRYPTO_FAMILY_UNSTRUCTURED_LATTICE |
      CRYPTO_FAMILY_CODE_BASED
    )
  }
  if (suiteId === MULTI_KEM_SUITE_NONLATTICE_HQC256_PSK) {
    return (
      CRYPTO_FAMILY_CLASSICAL_ECC |
      CRYPTO_FAMILY_CODE_BASED |
      CRYPTO_FAMILY_HASH_SYMMETRIC
    )
  }
  return 0
}

/**
 * Byte-for-byte isomorphic match for `#authority multi_kem_transcript_hash`
 * (`vendor/coax/coax/lib/crypto/multi_kem.coax`): `SHA3-256(ct || pk)`.
 */
export const multiKemTranscriptHash = (ct: Uint8Array, pk: Uint8Array): Uint8Array =>
  sha3_256(concatBytes(ct, pk))

/**
 * Byte-for-byte isomorphic match for `#authority multi_kem_combine`
 * (`vendor/coax/coax/lib/crypto/multi_kem.coax`, RFC-003 §3):
 *   `SHA3-256("oa.multikem.v1" || be16(suiteId) || u8(ssCount) || u8(hasPsk) || ssConcat || [psk32] || transcriptHash32)`
 */
export const multiKemCombine = (input: {
  readonly suiteId: number
  readonly sharedSecrets: ReadonlyArray<Uint8Array>
  readonly psk32?: Uint8Array | undefined
  readonly transcriptHash32: Uint8Array
}): Uint8Array => {
  if (multiKemSuiteFamilies(input.suiteId) === 0) {
    throw new RangeError(`Unknown oa.multikem.v1 suite_id: 0x${input.suiteId.toString(16)}`)
  }
  const ssCount = input.sharedSecrets.length
  if (ssCount < 1 || ssCount > 4) {
    throw new RangeError(`oa.multikem.v1 ssCount must be in 1..4 (got ${ssCount})`)
  }
  for (let i = 0; i < ssCount; i++) {
    if (input.sharedSecrets[i]!.length !== 32) {
      throw new RangeError(`oa.multikem.v1 sharedSecret[${i}] must be 32 bytes`)
    }
  }
  const hasPsk = input.psk32 !== undefined
  if (hasPsk && input.psk32!.length !== 32) {
    throw new RangeError(`oa.multikem.v1 psk32 must be 32 bytes (got ${input.psk32!.length})`)
  }
  if (input.transcriptHash32.length !== 32) {
    throw new RangeError(
      `oa.multikem.v1 transcriptHash32 must be 32 bytes (got ${input.transcriptHash32.length})`
    )
  }
  const parts: Array<Uint8Array> = [
    utf8Encode(MULTI_KEM_DOMAIN),
    writeU16Be(input.suiteId),
    new Uint8Array([ssCount, hasPsk ? 1 : 0]),
    ...input.sharedSecrets
  ]
  if (hasPsk) {
    parts.push(input.psk32!)
  }
  parts.push(input.transcriptHash32)
  return sha3_256(concatBytes(...parts))
}

/** RFC-003 §4.2 orthogonal wrap key: `BLAKE3-DeriveKey("oa.oa3e.wrap.v3", ssCombined32)`. */
export const deriveOa3eOrthoWrapKey = (ssCombined32: Uint8Array): Uint8Array => {
  if (ssCombined32.length !== 32) {
    throw new RangeError(`ssCombined32 must be 32 bytes (got ${ssCombined32.length})`)
  }
  return blake3DeriveKey("oa.oa3e.wrap.v3", ssCombined32, 32)
}

/**
 * Byte-for-byte parity with `#authority oa3e_admit_suite` (`runtime/crypto/pqc_envelope_v3.coax`).
 */
export const admitOa3eSuite = (input: {
  readonly suiteId: number
  readonly flags: number
  readonly requireOrthogonal: boolean
  readonly bannedFamilyMask: number
  readonly requireHashSig: boolean
}): number => {
  const { suiteId, flags, requireOrthogonal, bannedFamilyMask, requireHashSig } = input
  if (
    suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
    suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20 &&
    suiteId !== OA3E_SUITE_MLKEM768_AES256GCM &&
    suiteId !== OA3E_SUITE_ORTHOGONAL_XCP
  ) {
    return OA3E_ADMIT_DENY_UNKNOWN_SUITE
  }
  if ((flags & ~OA3E_FLAGS_KNOWN_MASK) !== 0) {
    return OA3E_ADMIT_DENY_UNKNOWN_FLAGS
  }
  const hasOobPsk = (flags & OA3E_FLAG_OOB_PSK) !== 0
  if (hasOobPsk && suiteId !== OA3E_SUITE_ORTHOGONAL_XCP) {
    return OA3E_ADMIT_DENY_UNKNOWN_FLAGS
  }
  if (((bannedFamilyMask >>> 0) & ~CRYPTO_FAMILY_KNOWN_MASK) !== 0) {
    return OA3E_ADMIT_DENY_BANNED_FAMILY
  }
  let pqMask: number = CRYPTO_FAMILY_STRUCTURED_LATTICE
  if (suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
    pqMask |= CRYPTO_FAMILY_CODE_BASED
    if (hasOobPsk) pqMask |= CRYPTO_FAMILY_HASH_SYMMETRIC
  }
  const surviving = pqMask & ((bannedFamilyMask ^ 0x1e) & 0x1e)
  if (surviving === 0) {
    return OA3E_ADMIT_DENY_BANNED_FAMILY
  }
  if (requireOrthogonal) {
    const famCount =
      ((surviving >>> 1) & 1) +
      ((surviving >>> 2) & 1) +
      ((surviving >>> 3) & 1) +
      ((surviving >>> 4) & 1)
    if (famCount < 2) {
      return OA3E_ADMIT_DENY_NOT_ORTHOGONAL
    }
  }
  if (requireHashSig) {
    if ((flags & OA3E_FLAG_HASH_SENDER_SIG) === 0) {
      return OA3E_ADMIT_DENY_NO_HASH_SIG
    }
    if ((bannedFamilyMask & CRYPTO_FAMILY_HASH_SYMMETRIC) !== 0) {
      return OA3E_ADMIT_DENY_BANNED_FAMILY
    }
  }
  return OA3E_ADMIT_ALLOW
}

/**
 * Byte-for-byte parity with `#authority cxs_admit_crypto_family`
 * (`runtime/convex-sync/sync-egress-gate.coax`, RFC-003 §5.4).
 */
export const admitCryptoFamily = (input: {
  readonly suiteId: number
  readonly hasHashRoot: boolean
  readonly hasPsk: boolean
  readonly requireOrthogonal: boolean
  readonly requireHashRoot: boolean
  readonly bannedFamilyMask: number
}): number => {
  const { suiteId, hasHashRoot, hasPsk, requireOrthogonal, requireHashRoot, bannedFamilyMask } =
    input
  if (((bannedFamilyMask >>> 0) & ~CRYPTO_FAMILY_KNOWN_MASK) !== 0) {
    return CXS_CRYPTO_DENY_BANNED_FAMILY
  }
  let pqMask = 0
  if (
    suiteId === OA3E_SUITE_MLKEM768_XCHACHA20 ||
    suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ||
    suiteId === OA3E_SUITE_MLKEM768_AES256GCM ||
    suiteId === 0xf001 ||
    suiteId === 0xf002
  ) {
    pqMask = CRYPTO_FAMILY_STRUCTURED_LATTICE
  } else if (suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
    pqMask = CRYPTO_FAMILY_STRUCTURED_LATTICE | CRYPTO_FAMILY_CODE_BASED
  } else if (suiteId === 0xf003) {
    pqMask =
      CRYPTO_FAMILY_STRUCTURED_LATTICE |
      CRYPTO_FAMILY_UNSTRUCTURED_LATTICE |
      CRYPTO_FAMILY_CODE_BASED
  } else {
    return CXS_CRYPTO_DENY_BANNED_FAMILY
  }
  if (hasPsk) {
    pqMask |= CRYPTO_FAMILY_HASH_SYMMETRIC
  }
  const surviving = pqMask & ((bannedFamilyMask ^ 0x1e) & 0x1e)
  if (surviving === 0) {
    return CXS_CRYPTO_DENY_BANNED_FAMILY
  }
  if (requireOrthogonal) {
    const famCount =
      ((surviving >>> 1) & 1) +
      ((surviving >>> 2) & 1) +
      ((surviving >>> 3) & 1) +
      ((surviving >>> 4) & 1)
    if (famCount < 2) {
      return CXS_CRYPTO_DENY_NOT_ORTHOGONAL
    }
  }
  if (requireHashRoot) {
    if (!hasHashRoot) {
      return CXS_CRYPTO_DENY_NO_HASH_ROOT
    }
    if ((bannedFamilyMask & CRYPTO_FAMILY_HASH_SYMMETRIC) !== 0) {
      return CXS_CRYPTO_DENY_BANNED_FAMILY
    }
  }
  return CXS_CRYPTO_ALLOW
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

export const requireOa3eProvider = (provider?: Oa3eCryptoProvider): Oa3eCryptoProvider => {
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

export interface Oa3eHashSenderSignature {
  readonly hashSigAlg: Oa3eHashSigAlg
  readonly signature: Uint8Array
}

export interface Oa3eRecipientWrap {
  readonly recipientKid: Uint8Array // 8 B
  readonly kemCapsule: Uint8Array // 1120 B, 1600 B, or variable self-delimiting for 0x0301
  readonly wrappedDek: Uint8Array // 48 B (or 0 B when OA3E_FLAG_HW_PSK is set)
  readonly ephP256Pk?: Uint8Array | undefined // 65 B SEC1 uncompressed when OA3E_FLAG_HW_PSK is set
  readonly mkSuiteId?: number | undefined // 2-byte oa.multikem.v1 suite_id for 0x0301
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
  readonly hasHashSenderSignature: boolean
  readonly isEpochDerivedDek: boolean
  readonly hasHwPsk: boolean
  readonly hasOobPsk: boolean
  readonly hasPacedStream: boolean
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
  /** Optional hash-only sender signature callback (`flags.bit3 = 1`, SLH-DSA 0x01 or SHRINCS 0x02). */
  readonly signHashSender?: ((sigDigest32: Uint8Array) => Oa3eHashSenderSignature) | undefined
  /** Optional 32-byte OOB PSK (`flags.bit4 = 1`, RFC-003 §4.1) for orthogonal suite 0x0301. */
  readonly oobPsk32?: Uint8Array | undefined
  /** Optional multi-KEM suite ID (default `MULTI_KEM_SUITE_MLKEM1024_HQC256 = 0x0102`) for suite 0x0301. */
  readonly multiKemSuiteId?: number | undefined
  /** Optional paced streaming flag (`flags.bit5 = 1`, RFC-003 §6.3). */
  readonly pacedStream?: boolean | undefined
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
  /** Optional 32-byte OOB PSK required when `flags & OA3E_FLAG_OOB_PSK !== 0`. */
  readonly oobPsk32?: Uint8Array | undefined
  /** Optional RFC-003 policy enforcement on open. */
  readonly bannedFamilyMask?: number | undefined
  readonly requireOrthogonal?: boolean | undefined
  readonly requireHashSenderSignature?: boolean | undefined
  readonly verifyHashSender?:
    | ((sigDigest32: Uint8Array, hashSig: Oa3eHashSenderSignature) => boolean)
    | undefined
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
  readonly hashSenderVerified?: boolean | undefined
  readonly hashSenderSignature?: Oa3eHashSenderSignature | undefined
  readonly senderKid: Uint8Array | null
  readonly chunkCount: number
}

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
// Wire & Chunk Helpers + Header Inspection
// ---------------------------------------------------------------------------

export const normalizeOa3eAad = (aad: Uint8Array | string | undefined): Uint8Array => {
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

export const buildOa3eSignatureTranscript = (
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

export const sealOa3eChunkAead = (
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

export const openOa3eChunkAead = (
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
  const chunkKey = deriveOa3eChunkKey(input.dek32, input.headerHash, chunkIndex, isFinal)
  const chunkAad = buildOa3eChunkAad(input.headerHash, chunkIndex, isFinal, input.callerAadHash)
  try {
    return sealOa3eChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, input.plaintext)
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
  const chunkKey = deriveOa3eChunkKey(input.dek32, input.headerHash, chunkIndex, isFinal)
  const chunkAad = buildOa3eChunkAad(input.headerHash, chunkIndex, isFinal, input.callerAadHash)
  try {
    return openOa3eChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, input.ciphertextWithTag)
  } finally {
    zeroizeBytes(chunkKey)
  }
}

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
  const hasHashSenderSignature = (flags & OA3E_FLAG_HASH_SENDER_SIG) !== 0
  const isEpochDerivedDek = (flags & OA3E_FLAG_EPOCH_DERIVED_DEK) !== 0
  const hasHwPsk = (flags & OA3E_FLAG_HW_PSK) !== 0
  const hasOobPsk = (flags & OA3E_FLAG_OOB_PSK) !== 0
  const hasPacedStream = (flags & OA3E_FLAG_PACED_STREAM) !== 0
  const recipientCount = readU16Be(envelope, 37)

  if (hasOobPsk && suite.suiteId !== OA3E_SUITE_ORTHOGONAL_XCP) {
    throw new Error(
      `OA3E invalid header: OA3E_FLAG_OOB_PSK requires suite 0x0301 (got 0x${suite.suiteId.toString(16)})`
    )
  }
  if (isEpochDerivedDek && (hasHwPsk || recipientCount !== 0)) {
    throw new Error(
      "OA3E invalid header: epoch_derived_dek forbids HW-PSK and requires n_recipients=0"
    )
  }
  if (hasHwPsk) {
    if (
      suite.suiteId !== OA3E_SUITE_MLKEM768_XCHACHA20 &&
      suite.suiteId !== OA3E_SUITE_MLKEM1024_XCHACHA20 &&
      suite.suiteId !== OA3E_SUITE_ORTHOGONAL_XCP
    ) {
      throw new Error(
        `OA3E invalid header: OA3E_FLAG_HW_PSK requires suite 0x0201, 0x0202, or 0x0301 (got 0x${suite.suiteId.toString(16)})`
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

  const headerBytes = envelope.slice(0, OA3E_HEADER_BYTES)
  const recipients: Array<Oa3eRecipientWrap> = []
  let pos = OA3E_HEADER_BYTES

  if (suite.suiteId === OA3E_SUITE_ORTHOGONAL_XCP && !hasHwPsk) {
    for (let i = 0; i < recipientCount; i++) {
      if (pos + OA3E_KID_BYTES + 2 + 4 > envelope.length) {
        throw new Error("OA3E 0x0301 envelope truncated in orthogonal recipient header")
      }
      const recipientKid = envelope.slice(pos, pos + OA3E_KID_BYTES)
      pos += OA3E_KID_BYTES
      const mkSuiteId = readU16Be(envelope, pos)
      pos += 2
      const capsuleLen = readU32Be(envelope, pos)
      pos += 4
      if (pos + capsuleLen + OA3E_WRAPPED_DEK_BYTES > envelope.length) {
        throw new Error("OA3E 0x0301 envelope truncated in orthogonal recipient capsule/wrappedDek")
      }
      const kemCapsule = envelope.slice(pos, pos + capsuleLen)
      pos += capsuleLen
      const wrappedDek = envelope.slice(pos, pos + OA3E_WRAPPED_DEK_BYTES)
      pos += OA3E_WRAPPED_DEK_BYTES
      recipients.push({ recipientKid, mkSuiteId, kemCapsule, wrappedDek })
    }
  } else {
    const entrySize = hasHwPsk
      ? OA3E_KID_BYTES + suite.kemCapsuleBytes + OA3E_P256_PK_BYTES
      : OA3E_KID_BYTES + suite.kemCapsuleBytes + OA3E_WRAPPED_DEK_BYTES
    const recipientsTotalBytes = recipientCount * entrySize
    if (OA3E_HEADER_BYTES + recipientsTotalBytes + OA3E_COMMIT_TAG_BYTES + OA3E_AEAD_TAG_BYTES > envelope.length) {
      throw new Error("OA3E envelope truncated in recipient wraps or commitment tag")
    }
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
  }

  const commitOffset = pos
  const streamOffset = commitOffset + OA3E_COMMIT_TAG_BYTES
  const minTotal =
    streamOffset + OA3E_AEAD_TAG_BYTES + (hasSenderSignature ? suite.sigTrailerBytes : 0)
  if (envelope.length < minTotal) {
    throw new Error("OA3E envelope truncated in recipient wraps or commitment tag")
  }

  const recipientsBytes = envelope.slice(OA3E_HEADER_BYTES, commitOffset)
  const headerHash = computeOa3eHeaderHash(headerBytes, recipientsBytes)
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
    hasHashSenderSignature,
    isEpochDerivedDek,
    hasHwPsk,
    hasOobPsk,
    hasPacedStream,
    recipientCount,
    recipients,
    headerBytes,
    recipientsBytes,
    headerHash,
    commitTag,
    streamOffset
  }
}
