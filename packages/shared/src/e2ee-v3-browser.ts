/**
 * Isomorphic Pure-ES2022 Hybrid Post-Quantum Crypto Provider (`Oa3eCryptoProvider`)
 * for Browser, Desktop Renderer, iOS/Android WKWebView, and Convex V8 Isolates.
 *
 * Implements:
 *   - `x25519-ml-kem-768` & `x25519-ml-kem-1024` (RFC 7748 + NIST FIPS 203 + X-Wing combiner)
 *   - `ed25519-ml-dsa-65` & `ed25519-ml-dsa-87` (RFC 8032 + NIST FIPS 204)
 *
 * Zero `node:*` imports, zero Node `Buffer`, zero `.wasm`.
 * 100% wire-compatible with `createNodeOa3eCryptoProvider()` and `vendor/coax`.
 */

import {
  combineHybridKemSecrets,
  getDefaultOa3eCryptoProvider,
  setDefaultOa3eCryptoProvider,
  type HybridKemEncapResult,
  type HybridKemKeyPair,
  type HybridKemRawDecapResult,
  type HybridKemRawEncapResult,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eCryptoProvider,
  type Oa3eKemAlgorithm,
  type Oa3eSigAlgorithm
} from "./e2ee-v3.ts"
import { randomBytes, readU32Be, writeU32Be, zeroizeBytes } from "./e2ee-v3-primitives.ts"
import {
  ed25519PublicFromSecret,
  ed25519Sign,
  ed25519Verify,
  x25519Ecdh,
  x25519PublicFromSecret
} from "./pqc-curve25519.ts"
import { mldsaKeygen, mldsaSignExt, mldsaVerifyExt, type MlDsaLevel } from "./pqc-ml-dsa.ts"
import {
  mlkemDecapsInternal,
  mlkemEncaps,
  mlkemEncapsInternal,
  mlkemKeygen,
  type MlKemLevel
} from "./pqc-ml-kem.ts"
import { concatBytes } from "./sha256.ts"

const encodeTwoBlobs = (a: Uint8Array, b: Uint8Array): Uint8Array =>
  concatBytes(writeU32Be(a.length), a, writeU32Be(b.length), b)

const decodeTwoBlobs = (encoded: Uint8Array): readonly [Uint8Array, Uint8Array] => {
  if (encoded.length < 8) {
    throw new Error("Malformed browser hybrid private key encoding")
  }
  const lenA = readU32Be(encoded, 0)
  const startB = 4 + lenA
  if (startB + 4 > encoded.length) {
    throw new Error("Malformed browser hybrid private key encoding (part A truncated)")
  }
  const lenB = readU32Be(encoded, startB)
  if (startB + 4 + lenB !== encoded.length) {
    throw new Error("Malformed browser hybrid private key encoding (part B length mismatch)")
  }
  return [encoded.subarray(4, 4 + lenA), encoded.subarray(startB + 4, startB + 4 + lenB)]
}

const kemLevel = (alg: Oa3eKemAlgorithm): MlKemLevel =>
  alg === "x25519-ml-kem-1024" ? 1024 : 768

const sigLevel = (alg: Oa3eSigAlgorithm): MlDsaLevel =>
  alg === "ed25519-ml-dsa-87" ? 87 : 65

const expectedKemPubBytes = (alg: Oa3eKemAlgorithm): number =>
  alg === "x25519-ml-kem-1024" ? 32 + 1568 : 32 + 1184

const expectedKemCapsuleBytes = (alg: Oa3eKemAlgorithm): number =>
  alg === "x25519-ml-kem-1024" ? 32 + 1568 : 32 + 1088

const expectedSigPubBytes = (alg: Oa3eSigAlgorithm): number =>
  alg === "ed25519-ml-dsa-87" ? 32 + 2592 : 32 + 1952

export const createBrowserOa3eCryptoProvider = (): Oa3eCryptoProvider => ({
  name: "isomorphic-pure-ts-pqc-v1",

  generateKemKeyPair(algorithm: Oa3eKemAlgorithm): HybridKemKeyPair {
    const level = kemLevel(algorithm)
    const xSk = randomBytes(32)
    const xPub = x25519PublicFromSecret(xSk)
    const { ek, dk } = mlkemKeygen(level)
    const secretKey = encodeTwoBlobs(xSk, dk)
    zeroizeBytes(xSk)
    zeroizeBytes(dk)
    return {
      algorithm,
      publicKey: concatBytes(xPub, ek),
      secretKey
    }
  },

  encapsulate(algorithm: Oa3eKemAlgorithm, recipientPublicKey: Uint8Array): HybridKemEncapResult {
    const expectedLen = expectedKemPubBytes(algorithm)
    if (recipientPublicKey.length !== expectedLen) {
      throw new RangeError(
        `Invalid ${algorithm} public key length: expected ${expectedLen}, got ${recipientPublicKey.length}`
      )
    }
    const level = kemLevel(algorithm)
    const xRecipPub = recipientPublicKey.subarray(0, 32)
    const pqRecipPub = recipientPublicKey.subarray(32)

    const xEphSk = randomBytes(32)
    const xEphPub = x25519PublicFromSecret(xEphSk)
    const xSs = x25519Ecdh(xEphSk, xRecipPub)
    zeroizeBytes(xEphSk)

    const { ciphertext: pqCt, sharedSecret: pqSs } = mlkemEncaps(level, pqRecipPub)
    const sharedSecret = combineHybridKemSecrets({
      algorithm,
      x25519SharedSecret: xSs,
      mlkemSharedSecret: pqSs,
      x25519EphemeralPub: xEphPub,
      recipientPublicKey,
      mlkemCiphertext: pqCt
    })
    zeroizeBytes(xSs)
    zeroizeBytes(pqSs)

    return {
      capsule: concatBytes(xEphPub, pqCt),
      sharedSecret
    }
  },

  decapsulate(
    algorithm: Oa3eKemAlgorithm,
    recipientSecretKey: Uint8Array,
    recipientPublicKey: Uint8Array,
    capsule: Uint8Array
  ): Uint8Array {
    const expectedCap = expectedKemCapsuleBytes(algorithm)
    if (capsule.length !== expectedCap) {
      throw new RangeError(
        `Invalid ${algorithm} capsule length: expected ${expectedCap}, got ${capsule.length}`
      )
    }
    const level = kemLevel(algorithm)
    const [xSk, pqDk] = decodeTwoBlobs(recipientSecretKey)
    const xEphPub = capsule.subarray(0, 32)
    const pqCt = capsule.subarray(32)

    const xSs = x25519Ecdh(xSk, xEphPub)
    const pqSs = mlkemDecapsInternal(level, pqDk, pqCt)
    const sharedSecret = combineHybridKemSecrets({
      algorithm,
      x25519SharedSecret: xSs,
      mlkemSharedSecret: pqSs,
      x25519EphemeralPub: xEphPub,
      recipientPublicKey,
      mlkemCiphertext: pqCt
    })
    zeroizeBytes(xSs)
    zeroizeBytes(pqSs)
    return sharedSecret
  },

  encapsulateRaw(
    algorithm: Oa3eKemAlgorithm,
    recipientPublicKey: Uint8Array,
    ephemeralSeed64?: Uint8Array
  ): HybridKemRawEncapResult {
    const expectedLen = expectedKemPubBytes(algorithm)
    if (recipientPublicKey.length !== expectedLen) {
      throw new RangeError(
        `Invalid ${algorithm} public key length: expected ${expectedLen}, got ${recipientPublicKey.length}`
      )
    }
    if (ephemeralSeed64 !== undefined && ephemeralSeed64.length !== 64) {
      throw new RangeError(`ephemeralSeed64 must be 64 bytes (got ${ephemeralSeed64.length})`)
    }
    const level = kemLevel(algorithm)
    const xRecipPub = recipientPublicKey.subarray(0, 32)
    const pqRecipPub = recipientPublicKey.subarray(32)
    const xEphSk = ephemeralSeed64 ? ephemeralSeed64.slice(0, 32) : randomBytes(32)
    try {
      const xEphPub = x25519PublicFromSecret(xEphSk)
      const xSs = x25519Ecdh(xEphSk, xRecipPub)
      const pq = ephemeralSeed64
        ? mlkemEncapsInternal(level, pqRecipPub, ephemeralSeed64.subarray(32, 64))
        : mlkemEncaps(level, pqRecipPub)
      return {
        capsule: concatBytes(xEphPub, pq.ciphertext),
        x25519SharedSecret: xSs,
        mlkemSharedSecret: pq.sharedSecret
      }
    } finally {
      zeroizeBytes(xEphSk)
    }
  },

  decapsulateRaw(
    algorithm: Oa3eKemAlgorithm,
    recipientSecretKey: Uint8Array,
    capsule: Uint8Array
  ): HybridKemRawDecapResult {
    const expectedCap = expectedKemCapsuleBytes(algorithm)
    if (capsule.length !== expectedCap) {
      throw new RangeError(
        `Invalid ${algorithm} capsule length: expected ${expectedCap}, got ${capsule.length}`
      )
    }
    const level = kemLevel(algorithm)
    const [xSk, pqDk] = decodeTwoBlobs(recipientSecretKey)
    const xEphPub = capsule.subarray(0, 32)
    const pqCt = capsule.subarray(32)
    return {
      x25519SharedSecret: x25519Ecdh(xSk, xEphPub),
      mlkemSharedSecret: mlkemDecapsInternal(level, pqDk, pqCt)
    }
  },

  generateSigKeyPair(algorithm: Oa3eSigAlgorithm): HybridSigKeyPair {
    const level = sigLevel(algorithm)
    const edSeed = randomBytes(32)
    const edPub = ed25519PublicFromSecret(edSeed)
    const { pk: pqPub, sk: pqSk } = mldsaKeygen(level)
    const secretKey = encodeTwoBlobs(edSeed, pqSk)
    zeroizeBytes(edSeed)
    zeroizeBytes(pqSk)
    return {
      algorithm,
      publicKey: concatBytes(edPub, pqPub),
      secretKey
    }
  },

  signHybrid(
    algorithm: Oa3eSigAlgorithm,
    secretKey: Uint8Array,
    message: Uint8Array
  ): HybridSignature {
    const level = sigLevel(algorithm)
    const [edSeed, pqSk] = decodeTwoBlobs(secretKey)
    const ed25519Sig = ed25519Sign(edSeed, message)
    const mldsaSig = mldsaSignExt(level, pqSk, message)
    return { ed25519Sig, mldsaSig }
  },

  verifyHybrid(
    algorithm: Oa3eSigAlgorithm,
    publicKey: Uint8Array,
    message: Uint8Array,
    signature: HybridSignature
  ): boolean {
    if (publicKey.length !== expectedSigPubBytes(algorithm)) return false
    const level = sigLevel(algorithm)
    try {
      const edPub = publicKey.subarray(0, 32)
      const pqPub = publicKey.subarray(32)
      if (!ed25519Verify(signature.ed25519Sig, message, edPub)) return false
      return mldsaVerifyExt(level, pqPub, message, signature.mldsaSig)
    } catch {
      return false
    }
  }
})

export const browserOa3eCryptoProvider: Oa3eCryptoProvider = createBrowserOa3eCryptoProvider()

export const installBrowserOa3eCryptoProvider = (): Oa3eCryptoProvider => {
  const existing = getDefaultOa3eCryptoProvider()
  if (existing) return existing
  setDefaultOa3eCryptoProvider(browserOa3eCryptoProvider)
  return browserOa3eCryptoProvider
}

export {
  CRYPTO_FAMILY_CLASSICAL_ECC,
  CRYPTO_FAMILY_CODE_BASED,
  CRYPTO_FAMILY_HASH_SYMMETRIC,
  CRYPTO_FAMILY_KNOWN_MASK,
  CRYPTO_FAMILY_PQ_MASK,
  CRYPTO_FAMILY_STRUCTURED_LATTICE,
  CRYPTO_FAMILY_UNSTRUCTURED_LATTICE,
  CXS_CRYPTO_ALLOW,
  CXS_CRYPTO_DENY_BANNED_FAMILY,
  CXS_CRYPTO_DENY_NOT_ORTHOGONAL,
  CXS_CRYPTO_DENY_NO_HASH_ROOT,
  MULTI_KEM_DOMAIN,
  MULTI_KEM_SUITE_MLKEM1024_FRODO1344,
  MULTI_KEM_SUITE_MLKEM1024_HQC256,
  MULTI_KEM_SUITE_NONLATTICE_HQC256_PSK,
  MULTI_KEM_SUITE_ORTHOGONAL_FULL,
  OA3E_ADMIT_ALLOW,
  OA3E_ADMIT_DENY_BANNED_FAMILY,
  OA3E_ADMIT_DENY_NOT_ORTHOGONAL,
  OA3E_ADMIT_DENY_NO_HASH_SIG,
  OA3E_ADMIT_DENY_UNKNOWN_FLAGS,
  OA3E_ADMIT_DENY_UNKNOWN_SUITE,
  OA3E_FLAG_HASH_SENDER_SIG,
  OA3E_FLAG_HW_PSK,
  OA3E_FLAG_OOB_PSK,
  OA3E_FLAG_PACED_STREAM,
  OA3E_FLAGS_KNOWN_MASK,
  OA3E_HASH_SIG_SHRINCS,
  OA3E_HASH_SIG_SLH_DSA,
  OA3E_HW_PSK_RECIPIENT_1024_BYTES,
  OA3E_HW_PSK_RECIPIENT_768_BYTES,
  OA3E_OACI_MAX_REQUEST_ID_BYTES,
  OA3E_OACI_NONCE_PREFIX_BYTES,
  OA3E_OACI_PAD_BUCKET_1024,
  OA3E_OACI_PAD_BUCKET_256,
  OA3E_OACI_PAD_BUCKET_256K,
  OA3E_OACI_PAD_BUCKET_MAX,
  OA3E_OACI_PAD_PREFIX_BYTES,
  OA3E_P256_PK_BYTES,
  OA3E_P256_SK_BYTES,
  OA3E_P256_SS_BYTES,
  OA3E_SUITE_ORTHOGONAL_XCP,
  admitCryptoFamily,
  admitOa3eSuite,
  buildOaciResponseChunkAad,
  buildOaciResponseChunkNonce,
  combineOaciMasterSecret,
  computeOaciPaddedLength,
  computeOaciTranscriptHash,
  deriveOa3eOrthoWrapKey,
  deriveOaciSubkeys,
  getRecommendedOa3eSuite,
  isValidOaciPadBucket,
  isValidP256PublicKey,
  multiKemCombine,
  multiKemTranscriptHash,
  openOa3eHwPsk,
  openOaciResponseChunk,
  p256Ecdh,
  p256GenerateKeyPair,
  p256PublicFromSecret,
  padOaciChunk,
  sealOa3eHwPsk,
  sealOaciResponseChunk,
  selectOaciBulkPadBucket,
  unpadOaciChunk,
  zeroizeOaciSubkeys,
  type HybridKemRawDecapResult,
  type HybridKemRawEncapResult,
  type Oa3eHashSenderSignature,
  type Oa3eHashSigAlg,
  type OaciDerivedSubkeys,
  type OpenOa3eHwPskOptions,
  type OpenOa3eHwPskResult,
  type SealOa3eHwPskOptions,
  type SealOa3eHwPskResult
} from "./e2ee-v3.ts"
