/**
 * `openagents.e2ee.v3` (`OA3E`) & `OACI PQ2`/`PQ3` Post-Quantum Signature Verification:
 *   - Multi-recipient `sealOa3e` / `openOa3e` (`0x0201`, `0x0202`, `0x0203`, `0x0301`)
 *   - NIST FIPS 205 SLH-DSA (`slh_dsa.coax`), Dual-Mode SHRINCS (`shrincs.coax`),
 *     RFC 6979 Deterministic ECDSA-P256 (`p256_ecdsa.coax`), and Multi-Algorithm OACI
 *     Receipt & Attestation Signatures (`0x00..0x03`, `oaci-sign.coax`).
 *
 * Strictly isomorphic (zero `node:*` imports, zero Node `Buffer`, zero `.wasm`).
 */

import { verifyP256EcdsaDigest } from "./att-verifier.ts"
import { recordNonFatalError } from "./error-format.ts"
import {
  CRYPTO_FAMILY_CLASSICAL_ECC, CRYPTO_FAMILY_HASH_SYMMETRIC, CRYPTO_FAMILY_KNOWN_MASK,
  CRYPTO_FAMILY_STRUCTURED_LATTICE, MULTI_KEM_SUITE_MLKEM1024_HQC256, OA3E_ADMIT_ALLOW,
  OA3E_AEAD_TAG_BYTES, OA3E_DEFAULT_CHUNK_SIZE, OA3E_FLAGS_KNOWN_MASK, OA3E_FLAG_EPOCH_DERIVED_DEK,
  OA3E_FLAG_HASH_SENDER_SIG, OA3E_FLAG_HW_PSK, OA3E_FLAG_OOB_PSK, OA3E_FLAG_PACED_STREAM,
  OA3E_FLAG_PQ_SENDER_SIG, OA3E_HEADER_BYTES, OA3E_KID_BYTES, OA3E_MAGIC, OA3E_MAX_CHUNK_SIZE,
  OA3E_MAX_RECIPIENTS, OA3E_MIN_CHUNK_SIZE, OA3E_OACI_PAD_BUCKET_256, OA3E_P256_PK_BYTES,
  OA3E_SUITE_MLKEM1024_XCHACHA20, OA3E_SUITE_MLKEM768_XCHACHA20, OA3E_SUITE_ORTHOGONAL_XCP, OA3E_VERSION,
  admitOa3eSuite, buildOa3eChunkAad, buildOa3eSignatureTranscript, computeOa3eCommitTag,
  computeOa3eHeaderHash, computeOa3eKeyId, deriveEpochObjectDek, deriveOa3eChunkKey,
  deriveOa3eOrthoWrapKey, encodeOa3eHeader, getOa3eSuiteSpec, inspectOa3eHeader, isValidP256PublicKey,
  multiKemCombine, multiKemTranscriptHash, normalizeOa3eAad, openOa3eChunkAead, p256Ecdh,
  p256GenerateKeyPair, p256PublicFromSecret, requireOa3eProvider, sealOa3eChunkAead,
  type Oa3eHashSenderSignature, type Oa3eKemAlgorithm, type OpenOa3eOptions, type OpenOa3eResult, type SealOa3eOptions
} from "./e2ee-v3-core.ts"
import {
  OACI_ORTHO_XMH_CT_BYTES, buildOaciResponseChunkAad, buildOaciResponseChunkNonce,
  combineOaciMasterSecret, computeOaciBoxKeyCommit, computeOaciTranscriptHash,
  decodeRawOrProviderKemSk, deriveOaciSessionKeysOrtho, deriveOaciSubkeys,
  isCanonicalHashSigSize, isValidOaciX25519PublicKey, oaciOrthoXmhDecaps, oaciOrthoXmhEncaps,
  openOa3eHwPsk, padOaciChunk, parseTrailingHashSenderSig, pureTsKemEncapsRaw,
  resolveOaciEffectivePsk, sealOa3eHwPsk, unpadOaciChunk, zeroizeOaciSubkeys,
  type OaciDerivedSubkeys
} from "./e2ee-v3-oaci.ts"
import {
  aes256GcmOpen, aes256GcmSeal, base64ToBytes, blake3DeriveKey, blake3Hash, blake3Keyed,
  bytesToBase64, chacha20Poly1305Open, chacha20Poly1305Seal, constantTimeEqual, hChaCha20,
  hkdfSha256, hmacSha256, randomBytes, readU16Be, readU32Be, sha3_256, writeU16Be, writeU32Be,
  writeU64Be, xchacha20Poly1305Open, xchacha20Poly1305Seal, zeroizeBytes
} from "./e2ee-v3-primitives.ts"
import { x25519Ecdh } from "./pqc-curve25519.ts"
import { mldsaSignExt, mldsaVerifyExt } from "./pqc-ml-dsa.ts"
import { mlkemDecapsInternal, type MlKemLevel } from "./pqc-ml-kem.ts"
import { Sha3Sponge, sha512Bytes } from "./pqc-sha3.ts"
import { Sha256, concatBytes, hexToBytes, sha256Bytes, utf8Encode } from "./sha256.ts"

export * from "./e2ee-v3-core.ts"
export * from "./e2ee-v3-oaci.ts"
export {
  aes256GcmOpen, aes256GcmSeal, base64ToBytes, blake3DeriveKey, blake3Hash, blake3Keyed,
  bytesToBase64, chacha20Poly1305Open, chacha20Poly1305Seal, constantTimeEqual, hChaCha20,
  hkdfSha256, hmacSha256, randomBytes, sha3_256, xchacha20Poly1305Open, xchacha20Poly1305Seal,
  zeroizeBytes
}

const MASK64 = 0xffff_ffff_ffff_ffffn

const mixEpochDekWithOobPsk = (dek32: Uint8Array, oobPsk32: Uint8Array): Uint8Array =>
  blake3Keyed(dek32, concatBytes(utf8Encode("oa.oa3e.oob_psk.v1"), oobPsk32), 32)

// ---------------------------------------------------------------------------
// Multi-Recipient OA3E Seal & Open (`sealOa3e` / `openOa3e`)
// ---------------------------------------------------------------------------

export const sealOa3e = (plaintext: Uint8Array, options: SealOa3eOptions): Uint8Array => {
  if (options.hwPskPublicKey !== undefined) {
    const recipientKeys = options.recipientPublicKeys ?? []
    if (recipientKeys.length !== 1) throw new Error("OA3E_FLAG_HW_PSK requires exactly one recipientPublicKey")
    if (options.epochBaseKey !== undefined || options.directDek !== undefined) {
      throw new Error("OA3E_FLAG_HW_PSK cannot be combined with epochBaseKey or directDek")
    }
    const res = sealOa3eHwPsk(plaintext, {
      suiteId:
        options.suiteId === OA3E_SUITE_ORTHOGONAL_XCP
          ? OA3E_SUITE_ORTHOGONAL_XCP
          : options.suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20
            ? OA3E_SUITE_MLKEM1024_XCHACHA20
            : OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: options.epochId, objectId: options.objectId, chunkSize: options.chunkSize, aad: options.aad,
      recipientPublicKey: recipientKeys[0]!, hwPskPublicKey: options.hwPskPublicKey, oobPsk32: options.oobPsk32,
      pacedStream: options.pacedStream, ephemeralP256SecretKey: options.ephemeralP256SecretKey,
      ephemeralKemSeed64: options.ephemeralKemSeed64, senderSigKeyPair: options.senderSigKeyPair,
      signHashSender: options.signHashSender, provider: options.provider
    })
    zeroizeOaciSubkeys(res.subkeys)
    return res.envelope
  }
  const suiteId = options.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20, suite = getOa3eSuiteSpec(suiteId)
  const epochId = BigInt(options.epochId ?? 0), objectId = options.objectId ? new Uint8Array(options.objectId) : randomBytes(16)
  if (objectId.length !== 16) throw new RangeError(`OA3E objectId must be 16 bytes (got ${objectId.length})`)
  const chunkSize = options.chunkSize ?? OA3E_DEFAULT_CHUNK_SIZE
  if (!Number.isInteger(chunkSize) || chunkSize < OA3E_MIN_CHUNK_SIZE || chunkSize > OA3E_MAX_CHUNK_SIZE) {
    throw new RangeError(`OA3E chunkSize must be an integer in ${OA3E_MIN_CHUNK_SIZE}..${OA3E_MAX_CHUNK_SIZE}`)
  }

  const hasEpochBase = options.epochBaseKey !== undefined, hasDirectDek = options.directDek !== undefined
  const isEpochDerived = hasEpochBase || hasDirectDek, recipientKeys = options.recipientPublicKeys ?? []
  if (hasEpochBase && hasDirectDek) throw new Error("Specify either epochBaseKey or directDek, not both")
  if (isEpochDerived && recipientKeys.length > 0) throw new Error("Specify either epochBaseKey/directDek or recipientPublicKeys, not both")
  if (!isEpochDerived && recipientKeys.length === 0) throw new Error("sealOa3e requires epochBaseKey, directDek, or recipientPublicKeys")
  if (hasDirectDek && options.directDek!.length !== 32) throw new RangeError("OA3E directDek must be 32 bytes")
  if (recipientKeys.length > OA3E_MAX_RECIPIENTS) throw new RangeError(`Too many OA3E recipients: ${recipientKeys.length}`)

  const hasSig = options.senderSigKeyPair !== undefined, hasHashSig = options.signHashSender !== undefined
  if (hasSig && options.senderSigKeyPair!.algorithm !== suite.sig) throw new Error("Sender signature key algorithm mismatch")
  const hasOobPsk = options.oobPsk32 !== undefined
  if (hasOobPsk) {
    if (suiteId !== OA3E_SUITE_ORTHOGONAL_XCP) throw new Error("OA3E_FLAG_OOB_PSK is only supported on suite 0x0301")
    if (options.oobPsk32!.length !== 32) throw new RangeError("OA3E oobPsk32 must be 32 bytes")
  }

  const flags =
    (hasSig ? OA3E_FLAG_PQ_SENDER_SIG : 0) |
    (isEpochDerived ? OA3E_FLAG_EPOCH_DERIVED_DEK : 0) |
    (hasHashSig ? OA3E_FLAG_HASH_SENDER_SIG : 0) |
    (hasOobPsk ? OA3E_FLAG_OOB_PSK : 0) |
    (options.pacedStream ? OA3E_FLAG_PACED_STREAM : 0)
  const headerBytes = encodeOa3eHeader({
    suiteId, epochId, objectId, chunkSize, flags, recipientCount: isEpochDerived ? 0 : recipientKeys.length
  })

  const rawDek32 = hasDirectDek
    ? new Uint8Array(options.directDek!)
    : hasEpochBase
      ? deriveEpochObjectDek(options.epochBaseKey!, epochId, objectId)
      : randomBytes(32)
  const dek32 = isEpochDerived && hasOobPsk ? mixEpochDekWithOobPsk(rawDek32, options.oobPsk32!) : rawDek32
  if (dek32 !== rawDek32) zeroizeBytes(rawDek32)

  try {
    const recipientParts: Array<Uint8Array> = []
    if (!isEpochDerived) {
      const provider = requireOa3eProvider(options.provider), wrapNonce = new Uint8Array(24)
      const mkSuiteId = options.multiKemSuiteId ?? MULTI_KEM_SUITE_MLKEM1024_HQC256
      for (const pub of recipientKeys) {
        if (pub.length !== suite.kemPublicKeyBytes) throw new RangeError(`Recipient KEM pk must be ${suite.kemPublicKeyBytes} bytes`)
        const kid = computeOa3eKeyId(pub)
        const { capsule, sharedSecret } = provider.encapsulate(suite.kem, pub)
        if (capsule.length !== suite.kemCapsuleBytes || sharedSecret.length !== 32) {
          throw new Error(`Provider ${provider.name} returned invalid KEM capsule/secret sizes`)
        }
        if (suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
          const ssCombined = multiKemCombine({
            suiteId: mkSuiteId, sharedSecrets: [sharedSecret],
            ...(hasOobPsk ? { psk32: options.oobPsk32! } : {}),
            transcriptHash32: multiKemTranscriptHash(capsule, pub)
          })
          const kWrap = deriveOa3eOrthoWrapKey(ssCombined)
          const wrappedDek = xchacha20Poly1305Seal(kWrap, wrapNonce, concatBytes(headerBytes, kid, writeU16Be(mkSuiteId)), dek32)
          for (const b of [sharedSecret, ssCombined, kWrap]) zeroizeBytes(b)
          recipientParts.push(kid, writeU16Be(mkSuiteId), writeU32Be(capsule.length), capsule, wrappedDek)
        } else {
          const kek = blake3Keyed(sharedSecret, concatBytes(utf8Encode("oa.e2ee.v3.wrap"), headerBytes, kid), 32)
          const wrappedDek = xchacha20Poly1305Seal(kek, wrapNonce, concatBytes(headerBytes, kid, capsule), dek32)
          zeroizeBytes(sharedSecret)
          zeroizeBytes(kek)
          recipientParts.push(kid, capsule, wrappedDek)
        }
      }
    }

    const recipientsBytes = concatBytes(...recipientParts)
    const headerHash = computeOa3eHeaderHash(headerBytes, recipientsBytes)
    const commitTag = computeOa3eCommitTag(dek32, headerHash)
    const callerAadHash = blake3Hash(normalizeOa3eAad(options.aad), 32)
    const chunkParts: Array<Uint8Array> = [], chunkTags: Array<Uint8Array> = []
    const totalChunks = plaintext.length === 0 ? 1 : Math.ceil(plaintext.length / chunkSize)
    for (let k = 0; k < totalChunks; k++) {
      const ptChunk = plaintext.subarray(k * chunkSize, Math.min(plaintext.length, (k + 1) * chunkSize))
      const isFinal = k === totalChunks - 1 ? 1 : 0, chunkIndex = BigInt(k)
      const chunkKey = deriveOa3eChunkKey(dek32, headerHash, chunkIndex, isFinal)
      try {
        const ctChunk = sealOa3eChunkAead(suite.aead, chunkKey, chunkIndex, buildOa3eChunkAad(headerHash, chunkIndex, isFinal, callerAadHash), ptChunk)
        chunkParts.push(ctChunk)
        chunkTags.push(ctChunk.subarray(ctChunk.length - OA3E_AEAD_TAG_BYTES))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    const parts: Array<Uint8Array> = [headerBytes, recipientsBytes, commitTag, ...chunkParts]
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
    return concatBytes(...parts)
  } finally {
    zeroizeBytes(dek32)
  }
}

export const openOa3e = (envelope: Uint8Array, options: OpenOa3eOptions): OpenOa3eResult => {
  if (envelope.length >= OA3E_HEADER_BYTES && (readU16Be(envelope, 35) & OA3E_FLAG_HW_PSK) !== 0) {
    const res = openOa3eHwPsk(envelope, {
      aad: options.aad, recipientKeyPair: options.recipientKeyPair, recipientSecretKeyRaw: options.recipientSecretKeyRaw,
      hwPskPublicKey: options.hwPskPublicKey, hwPskSharedSecret: options.hwPskSharedSecret, hwPskSecretKey: options.hwPskSecretKey,
      oobPsk32: options.oobPsk32, senderSigPublicKey: options.senderSigPublicKey,
      requireSenderSignature: options.requireSenderSignature, verifyHashSender: options.verifyHashSender,
      requireHashSenderSignature: options.requireHashSenderSignature, provider: options.provider
    })
    zeroizeOaciSubkeys(res.subkeys)
    return {
      plaintext: res.plaintext, header: res.header, senderVerified: res.senderVerified,
      ...(res.hashSenderVerified !== undefined ? { hashSenderVerified: res.hashSenderVerified } : {}),
      ...(res.hashSenderSignature !== undefined ? { hashSenderSignature: res.hashSenderSignature } : {}),
      senderKid: res.senderKid, chunkCount: res.chunkCount
    }
  }
  const header = inspectOa3eHeader(envelope), { suite } = header
  if (options.bannedFamilyMask !== undefined || options.requireOrthogonal || options.requireHashSenderSignature) {
    const verdict = admitOa3eSuite({
      suiteId: header.suiteId, flags: header.flags,
      requireOrthogonal: options.requireOrthogonal ?? false,
      bannedFamilyMask: options.bannedFamilyMask ?? 0,
      requireHashSig: options.requireHashSenderSignature ?? false
    })
    if (verdict !== OA3E_ADMIT_ALLOW) throw new Error(`OA3E suite admission refused by RFC-003 policy (code=${verdict})`)
  }
  if (options.requireSenderSignature && !header.hasSenderSignature) throw new Error("OA3E envelope missing required PQ sender signature")
  if (header.hasOobPsk && (!options.oobPsk32 || options.oobPsk32.length !== 32)) {
    throw new Error("OA3E envelope requires 32-byte oobPsk32 (OA3E_FLAG_OOB_PSK set)")
  }

  let dek32: Uint8Array
  if (header.isEpochDerivedDek) {
    if (options.directDek !== undefined && options.epochBaseKey !== undefined) {
      throw new Error("Specify either epochBaseKey or directDek, not both")
    }
    let rawDek32: Uint8Array
    if (options.directDek !== undefined) {
      if (options.directDek.length !== 32) throw new RangeError("OA3E directDek must be 32 bytes")
      rawDek32 = new Uint8Array(options.directDek)
    } else if (options.epochBaseKey !== undefined) {
      rawDek32 = deriveEpochObjectDek(options.epochBaseKey, header.epochId, header.objectId)
    } else {
      throw new Error("OA3E envelope uses epoch_derived_dek; epochBaseKey or directDek is required")
    }
    dek32 = header.hasOobPsk ? mixEpochDekWithOobPsk(rawDek32, options.oobPsk32!) : rawDek32
    if (dek32 !== rawDek32) zeroizeBytes(rawDek32)
  } else {
    if (!options.recipientKeyPair) throw new Error("OA3E envelope uses KEM wraps; recipientKeyPair is required")
    if (options.recipientKeyPair.algorithm !== suite.kem) throw new Error("Recipient KEM key algorithm mismatch")
    const provider = requireOa3eProvider(options.provider), myKid = computeOa3eKeyId(options.recipientKeyPair.publicKey)
    const matching = header.recipients.filter((r) => constantTimeEqual(r.recipientKid, myKid))
    if (matching.length === 0) throw new Error("OA3E decryption failed: recipient key ID not found in envelope")
    const wrapNonce = new Uint8Array(24)
    let unwrapped: Uint8Array | null = null
    for (const entry of matching) {
      try {
        const sharedSecret = provider.decapsulate(
          suite.kem, options.recipientKeyPair.secretKey, options.recipientKeyPair.publicKey, entry.kemCapsule
        )
        if (header.suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
          const mkSuiteId = entry.mkSuiteId ?? MULTI_KEM_SUITE_MLKEM1024_HQC256
          const ssCombined = multiKemCombine({
            suiteId: mkSuiteId, sharedSecrets: [sharedSecret],
            ...(header.hasOobPsk ? { psk32: options.oobPsk32! } : {}),
            transcriptHash32: multiKemTranscriptHash(entry.kemCapsule, options.recipientKeyPair.publicKey)
          })
          const kWrap = deriveOa3eOrthoWrapKey(ssCombined)
          try {
            unwrapped = xchacha20Poly1305Open(kWrap, wrapNonce, concatBytes(header.headerBytes, entry.recipientKid, writeU16Be(mkSuiteId)), entry.wrappedDek)
            break
          } finally {
            for (const b of [sharedSecret, ssCombined, kWrap]) zeroizeBytes(b)
          }
        } else {
          const kek = blake3Keyed(sharedSecret, concatBytes(utf8Encode("oa.e2ee.v3.wrap"), header.headerBytes, entry.recipientKid), 32)
          try {
            unwrapped = xchacha20Poly1305Open(kek, wrapNonce, concatBytes(header.headerBytes, entry.recipientKid, entry.kemCapsule), entry.wrappedDek)
            break
          } finally {
            zeroizeBytes(sharedSecret)
            zeroizeBytes(kek)
          }
        }
      } catch (err) {
        recordNonFatalError("e2ee-v3.tryUnwrapRecipient", err)
      }
    }
    if (!unwrapped || unwrapped.length !== 32) throw new Error("OA3E decryption failed: unable to unwrap DEK")
    dek32 = unwrapped
  }

  try {
    if (!constantTimeEqual(header.commitTag, computeOa3eCommitTag(dek32, header.headerHash))) {
      throw new Error("OA3E key commitment verification failed")
    }
    let payloadAndSigEnd = envelope.length, parsedHashSig: Oa3eHashSenderSignature | undefined
    if (header.hasHashSenderSignature) {
      const minOff = header.streamOffset + OA3E_AEAD_TAG_BYTES + (header.hasSenderSignature ? suite.sigTrailerBytes : 0)
      const parsed = parseTrailingHashSenderSig(envelope, minOff)
      payloadAndSigEnd = parsed.trailerStart
      parsedHashSig = parsed.hashSig
    }
    const streamEnd = header.hasSenderSignature ? payloadAndSigEnd - suite.sigTrailerBytes : payloadAndSigEnd
    if (streamEnd < header.streamOffset + OA3E_AEAD_TAG_BYTES) throw new Error("OA3E envelope truncated in chunk stream")
    const streamBytes = envelope.subarray(header.streamOffset, streamEnd)
    const stride = header.chunkSize + OA3E_AEAD_TAG_BYTES, chunkCount = Math.ceil(streamBytes.length / stride)
    if (chunkCount === 0) throw new Error("OA3E envelope contains zero chunks")
    if (streamBytes.length - (chunkCount - 1) * stride < OA3E_AEAD_TAG_BYTES) {
      throw new Error("OA3E final chunk shorter than 16-byte AEAD authentication tag")
    }
    const chunkTags: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cEnd = Math.min(streamBytes.length, (k + 1) * stride)
      chunkTags.push(streamBytes.subarray(cEnd - OA3E_AEAD_TAG_BYTES, cEnd))
    }

    let senderVerified = false, senderKid: Uint8Array | null = null
    if (header.hasSenderSignature) {
      senderKid = envelope.slice(streamEnd, streamEnd + OA3E_KID_BYTES)
      const ed25519Sig = envelope.subarray(streamEnd + OA3E_KID_BYTES, streamEnd + OA3E_KID_BYTES + suite.ed25519SigBytes)
      const mldsaSig = envelope.subarray(streamEnd + OA3E_KID_BYTES + suite.ed25519SigBytes, payloadAndSigEnd)
      if (options.senderSigPublicKey !== undefined) {
        if (!constantTimeEqual(senderKid, computeOa3eKeyId(options.senderSigPublicKey))) {
          throw new Error("OA3E sender signature verification failed: sender_kid mismatch")
        }
        const transcript = buildOa3eSignatureTranscript(header.headerHash, header.commitTag, chunkTags)
        if (!requireOa3eProvider(options.provider).verifyHybrid(suite.sig, options.senderSigPublicKey, transcript, { ed25519Sig, mldsaSig })) {
          throw new Error("OA3E hybrid Ed25519 + ML-DSA sender signature verification failed")
        }
        senderVerified = true
      } else if (options.requireSenderSignature) {
        throw new Error("OA3E requireSenderSignature=true requires senderSigPublicKey")
      }
    }

    let hashSenderVerified: boolean | undefined
    if (header.hasHashSenderSignature && parsedHashSig !== undefined) {
      if (options.verifyHashSender !== undefined) {
        const sigDigest32 = blake3Hash(buildOa3eSignatureTranscript(header.headerHash, header.commitTag, chunkTags), 32)
        if (!options.verifyHashSender(sigDigest32, parsedHashSig)) {
          throw new Error("OA3E hash-based sender signature verification failed")
        }
        hashSenderVerified = true
      } else if (options.requireHashSenderSignature) {
        throw new Error("OA3E requireHashSenderSignature=true requires verifyHashSender callback")
      } else {
        hashSenderVerified = false
      }
    }

    const callerAadHash = blake3Hash(normalizeOa3eAad(options.aad), 32), plainChunks: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const ctChunk = streamBytes.subarray(k * stride, Math.min(streamBytes.length, (k + 1) * stride))
      const isFinal = k === chunkCount - 1 ? 1 : 0, chunkIndex = BigInt(k)
      const chunkKey = deriveOa3eChunkKey(dek32, header.headerHash, chunkIndex, isFinal)
      try {
        plainChunks.push(openOa3eChunkAead(suite.aead, chunkKey, chunkIndex, buildOa3eChunkAad(header.headerHash, chunkIndex, isFinal, callerAadHash), ctChunk))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    return {
      plaintext: concatBytes(...plainChunks), header, senderVerified,
      ...(hashSenderVerified !== undefined ? { hashSenderVerified } : {}),
      ...(parsedHashSig !== undefined ? { hashSenderSignature: parsedHashSig } : {}),
      senderKid, chunkCount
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
// FIPS 205 SLH-DSA & Dual-Mode SHRINCS (`slh_dsa.coax`, `shrincs.coax`)
// ---------------------------------------------------------------------------

export const SLH_ALG_SHA2_128S = 0 as const
export const SLH_ALG_SHAKE_128S = 1 as const
export const SLH_ALG_SHA2_256S = 2 as const
export const SLH_ALG_SHAKE_256S = 3 as const
export const SLH_ALG_SHA2_128F = 4 as const
export const SLH_ALG_SHAKE_128F = 5 as const
export const SLH_ALG_SHA2_192S = 6 as const
export const SLH_ALG_SHAKE_192S = 7 as const
export const SLH_ALG_SHA2_192F = 8 as const
export const SLH_ALG_SHAKE_192F = 9 as const
export const SLH_ALG_SHA2_256F = 10 as const
export const SLH_ALG_SHAKE_256F = 11 as const

export interface SlhDsaParamSpec {
  readonly isShake: boolean
  readonly n: number
  readonly h: number
  readonly d: number
  readonly hp: number
  readonly a: number
  readonly k: number
  readonly wotsLen: number
  readonly m: number
  readonly mdBytes: number
  readonly treeBytes: number
  readonly leafBytes: number
  readonly pkBytes: number
  readonly skBytes: number
  readonly sigBytes: number
}

const SLH_ADRS_WOTS_HASH = 0, SLH_ADRS_WOTS_PK = 1, SLH_ADRS_TREE = 2
const SLH_ADRS_FORS_TREE = 3, SLH_ADRS_FORS_ROOTS = 4, SLH_ADRS_WOTS_PRF = 5, SLH_ADRS_FORS_PRF = 6

export const slhDsaParams = (alg: number): SlhDsaParamSpec => {
  if (alg === SLH_ALG_SHA2_128S || alg === SLH_ALG_SHAKE_128S) {
    return { isShake: alg === SLH_ALG_SHAKE_128S, n: 16, h: 63, d: 7, hp: 9, a: 12, k: 14, wotsLen: 35, m: 30, mdBytes: 21, treeBytes: 7, leafBytes: 2, pkBytes: 32, skBytes: 64, sigBytes: 7856 }
  }
  if (alg === SLH_ALG_SHA2_256S || alg === SLH_ALG_SHAKE_256S) {
    return { isShake: alg === SLH_ALG_SHAKE_256S, n: 32, h: 64, d: 8, hp: 8, a: 14, k: 22, wotsLen: 67, m: 47, mdBytes: 39, treeBytes: 7, leafBytes: 1, pkBytes: 64, skBytes: 128, sigBytes: 29792 }
  }
  if (alg === SLH_ALG_SHA2_128F || alg === SLH_ALG_SHAKE_128F) {
    return { isShake: alg === SLH_ALG_SHAKE_128F, n: 16, h: 66, d: 22, hp: 3, a: 6, k: 33, wotsLen: 35, m: 34, mdBytes: 25, treeBytes: 8, leafBytes: 1, pkBytes: 32, skBytes: 64, sigBytes: 17088 }
  }
  if (alg === SLH_ALG_SHA2_192S || alg === SLH_ALG_SHAKE_192S) {
    return { isShake: alg === SLH_ALG_SHAKE_192S, n: 24, h: 63, d: 7, hp: 9, a: 14, k: 17, wotsLen: 51, m: 39, mdBytes: 30, treeBytes: 7, leafBytes: 2, pkBytes: 48, skBytes: 96, sigBytes: 16224 }
  }
  if (alg === SLH_ALG_SHA2_192F || alg === SLH_ALG_SHAKE_192F) {
    return { isShake: alg === SLH_ALG_SHAKE_192F, n: 24, h: 66, d: 22, hp: 3, a: 8, k: 33, wotsLen: 51, m: 42, mdBytes: 33, treeBytes: 8, leafBytes: 1, pkBytes: 48, skBytes: 96, sigBytes: 35664 }
  }
  if (alg === SLH_ALG_SHA2_256F || alg === SLH_ALG_SHAKE_256F) {
    return { isShake: alg === SLH_ALG_SHAKE_256F, n: 32, h: 68, d: 17, hp: 4, a: 9, k: 35, wotsLen: 67, m: 49, mdBytes: 40, treeBytes: 8, leafBytes: 1, pkBytes: 64, skBytes: 128, sigBytes: 49856 }
  }
  throw new RangeError(`Unsupported SLH-DSA algorithm id: ${alg}`)
}

const slhPutU32 = (adrs: Uint8Array, off: number, v: number): void => {
  adrs[off] = (v >>> 24) & 0xff
  adrs[off + 1] = (v >>> 16) & 0xff
  adrs[off + 2] = (v >>> 8) & 0xff
  adrs[off + 3] = v & 0xff
}
const slhAdrsSetLayer = (adrs: Uint8Array, layer: number): void => slhPutU32(adrs, 0, layer >>> 0)
const slhAdrsSetTree = (adrs: Uint8Array, tree: bigint): void => {
  slhPutU32(adrs, 4, 0)
  slhPutU32(adrs, 8, Number((tree >> 32n) & 0xffff_ffffn))
  slhPutU32(adrs, 12, Number(tree & 0xffff_ffffn))
}
const slhAdrsSetTypeClear = (adrs: Uint8Array, typ: number): void => {
  slhPutU32(adrs, 16, typ >>> 0)
  adrs.fill(0, 20, 32)
}
const slhAdrsSetKp = (adrs: Uint8Array, kp: number): void => slhPutU32(adrs, 20, kp >>> 0)
const slhAdrsSetChainOrHeight = (adrs: Uint8Array, v: number): void => slhPutU32(adrs, 24, v >>> 0)
const slhAdrsSetHashOrIndex = (adrs: Uint8Array, v: number): void => slhPutU32(adrs, 28, v >>> 0)
const slhAdrsCompress = (adrs32: Uint8Array, out22: Uint8Array): void => {
  out22[0] = adrs32[3]!
  out22.set(adrs32.subarray(8, 16), 1)
  out22[9] = adrs32[19]!
  out22.set(adrs32.subarray(20, 32), 10)
}

interface SlhHashCtx {
  readonly p: SlhDsaParamSpec
  readonly pkSeed: Uint8Array
  readonly pad64: Uint8Array
  readonly pad128: Uint8Array
}

const makeSlhHashCtx = (p: SlhDsaParamSpec, pkSeed: Uint8Array): SlhHashCtx => {
  const pad64 = new Uint8Array(64), pad128 = new Uint8Array(128)
  pad64.set(pkSeed.subarray(0, p.n), 0)
  pad128.set(pkSeed.subarray(0, p.n), 0)
  return { p, pkSeed: pkSeed.slice(0, p.n), pad64, pad128 }
}

const slhThashOne = (hc: SlhHashCtx, adrs32: Uint8Array, inBytes: Uint8Array): Uint8Array => {
  if (hc.p.isShake) {
    const sp = Sha3Sponge.shake256()
    try { return sp.absorb(hc.pkSeed).absorb(adrs32).absorb(inBytes).squeeze(hc.p.n) } finally { sp.wipe() }
  }
  const adrs22 = new Uint8Array(22)
  slhAdrsCompress(adrs32, adrs22)
  return new Sha256().update(hc.pad64).update(adrs22).update(inBytes).digest().subarray(0, hc.p.n)
}

const slhThashPair = (hc: SlhHashCtx, adrs32: Uint8Array, in1: Uint8Array, in2: Uint8Array): Uint8Array => {
  if (hc.p.isShake) {
    const sp = Sha3Sponge.shake256()
    try { return sp.absorb(hc.pkSeed).absorb(adrs32).absorb(in1).absorb(in2).squeeze(hc.p.n) } finally { sp.wipe() }
  }
  const adrs22 = new Uint8Array(22)
  slhAdrsCompress(adrs32, adrs22)
  if (hc.p.n === 16) return new Sha256().update(hc.pad64).update(adrs22).update(in1).update(in2).digest().subarray(0, 16)
  return sha512Bytes(hc.pad128, adrs22, in1, in2).subarray(0, hc.p.n)
}

const slhThashTl = (hc: SlhHashCtx, adrs32: Uint8Array, inWide: Uint8Array): Uint8Array => {
  if (hc.p.isShake) {
    const sp = Sha3Sponge.shake256()
    try { return sp.absorb(hc.pkSeed).absorb(adrs32).absorb(inWide).squeeze(hc.p.n) } finally { sp.wipe() }
  }
  const adrs22 = new Uint8Array(22)
  slhAdrsCompress(adrs32, adrs22)
  if (hc.p.n === 16) return new Sha256().update(hc.pad64).update(adrs22).update(inWide).digest().subarray(0, 16)
  return sha512Bytes(hc.pad128, adrs22, inWide).subarray(0, hc.p.n)
}

const hmacSha512 = (key: Uint8Array, data: Uint8Array): Uint8Array => {
  const ipad = new Uint8Array(128), opad = new Uint8Array(128)
  for (let i = 0; i < 128; i++) {
    const kb = i < key.length ? key[i]! : 0
    ipad[i] = kb ^ 0x36
    opad[i] = kb ^ 0x5c
  }
  try {
    return sha512Bytes(opad, sha512Bytes(ipad, data))
  } finally {
    zeroizeBytes(ipad)
    zeroizeBytes(opad)
  }
}

const slhPrfMsg = (p: SlhDsaParamSpec, skPrf: Uint8Array, optRand: Uint8Array, prefix: Uint8Array, msg: Uint8Array): Uint8Array => {
  if (p.isShake) {
    const sp = Sha3Sponge.shake256()
    try { return sp.absorb(skPrf).absorb(optRand).absorb(prefix).absorb(msg).squeeze(p.n) } finally { sp.wipe() }
  }
  const data = concatBytes(optRand, prefix, msg)
  return (p.n === 16 ? hmacSha256(skPrf, data) : hmacSha512(skPrf, data)).subarray(0, p.n)
}

const slhHMsg = (p: SlhDsaParamSpec, rBytes: Uint8Array, pkSeed: Uint8Array, pkRoot: Uint8Array, prefix: Uint8Array, msg: Uint8Array): Uint8Array => {
  if (p.isShake) {
    const sp = Sha3Sponge.shake256()
    try { return sp.absorb(rBytes).absorb(pkSeed).absorb(pkRoot).absorb(prefix).absorb(msg).squeeze(p.m) } finally { sp.wipe() }
  }
  if (p.n === 16) {
    const h0 = sha256Bytes(rBytes, pkSeed, pkRoot, prefix, msg), out = new Uint8Array(p.m)
    let written = 0, ctr = 0
    while (written < p.m) {
      const blk = sha256Bytes(rBytes, pkSeed, h0, writeU32Be(ctr++))
      const take = Math.min(32, p.m - written)
      out.set(blk.subarray(0, take), written)
      written += take
    }
    return out
  }
  return sha512Bytes(rBytes, pkSeed, sha512Bytes(rBytes, pkSeed, pkRoot, prefix, msg), writeU32Be(0)).subarray(0, p.m)
}

const slhWotsDigits = (p: SlhDsaParamSpec, msgN: Uint8Array): Uint32Array => {
  const digits = new Uint32Array(p.wotsLen), len1 = 2 * p.n
  let csum = 0
  for (let i = 0; i < p.n; i++) {
    const hi = msgN[i]! >>> 4, lo = msgN[i]! & 0x0f
    digits[2 * i] = hi
    digits[2 * i + 1] = lo
    csum += 15 - hi + (15 - lo)
  }
  digits[len1] = (csum >>> 8) & 0x0f
  digits[len1 + 1] = (csum >>> 4) & 0x0f
  digits[len1 + 2] = csum & 0x0f
  return digits
}

const slhWotsChain = (hc: SlhHashCtx, xIn: Uint8Array, start: number, steps: number, adrs32: Uint8Array): Uint8Array => {
  let cur: Uint8Array = xIn.slice(0, hc.p.n)
  const localAdrs = new Uint8Array(adrs32)
  for (let j = 0; j < steps; j++) {
    slhAdrsSetHashOrIndex(localAdrs, start + j)
    cur = slhThashOne(hc, localAdrs, cur)
  }
  return cur
}

const slhWotsPkGen = (hc: SlhHashCtx, skSeed: Uint8Array, adrs32: Uint8Array): Uint8Array => {
  const { p } = hc, kp = readU32Be(adrs32, 20), skAdrs = new Uint8Array(adrs32), chainAdrs = new Uint8Array(adrs32)
  slhAdrsSetTypeClear(skAdrs, SLH_ADRS_WOTS_PRF)
  slhAdrsSetKp(skAdrs, kp)
  const buf = new Uint8Array(p.wotsLen * p.n)
  for (let i = 0; i < p.wotsLen; i++) {
    slhAdrsSetChainOrHeight(skAdrs, i)
    const skI = slhThashOne(hc, skAdrs, skSeed)
    slhAdrsSetChainOrHeight(chainAdrs, i)
    buf.set(slhWotsChain(hc, skI, 0, 15, chainAdrs), i * p.n)
    zeroizeBytes(skI)
  }
  const pkAdrs = new Uint8Array(adrs32)
  slhAdrsSetTypeClear(pkAdrs, SLH_ADRS_WOTS_PK)
  slhAdrsSetKp(pkAdrs, kp)
  return slhThashTl(hc, pkAdrs, buf)
}

const slhWotsSign = (hc: SlhHashCtx, skSeed: Uint8Array, msgN: Uint8Array, adrs32: Uint8Array): Uint8Array => {
  const { p } = hc, digits = slhWotsDigits(p, msgN), kp = readU32Be(adrs32, 20)
  const skAdrs = new Uint8Array(adrs32), chainAdrs = new Uint8Array(adrs32), out = new Uint8Array(p.wotsLen * p.n)
  slhAdrsSetTypeClear(skAdrs, SLH_ADRS_WOTS_PRF)
  slhAdrsSetKp(skAdrs, kp)
  for (let i = 0; i < p.wotsLen; i++) {
    slhAdrsSetChainOrHeight(skAdrs, i)
    const skI = slhThashOne(hc, skAdrs, skSeed)
    slhAdrsSetChainOrHeight(chainAdrs, i)
    out.set(slhWotsChain(hc, skI, 0, digits[i]!, chainAdrs), i * p.n)
    zeroizeBytes(skI)
  }
  return out
}

const slhWotsPkFromSig = (hc: SlhHashCtx, sigWots: Uint8Array, msgN: Uint8Array, adrs32: Uint8Array): Uint8Array => {
  const { p } = hc, digits = slhWotsDigits(p, msgN), kp = readU32Be(adrs32, 20)
  const chainAdrs = new Uint8Array(adrs32), buf = new Uint8Array(p.wotsLen * p.n)
  for (let i = 0; i < p.wotsLen; i++) {
    slhAdrsSetChainOrHeight(chainAdrs, i)
    const d = digits[i]!
    buf.set(slhWotsChain(hc, sigWots.subarray(i * p.n, (i + 1) * p.n), d, 15 - d, chainAdrs), i * p.n)
  }
  const pkAdrs = new Uint8Array(adrs32)
  slhAdrsSetTypeClear(pkAdrs, SLH_ADRS_WOTS_PK)
  slhAdrsSetKp(pkAdrs, kp)
  return slhThashTl(hc, pkAdrs, buf)
}

const slhXmssTreeAndAuth = (
  hc: SlhHashCtx, skSeed: Uint8Array, layer: number, tree: bigint, targetIdx: number, recordAuth: boolean
): { readonly root: Uint8Array; readonly auth: Uint8Array } => {
  const { p } = hc, leaves = 1 << p.hp, auth = new Uint8Array(recordAuth ? p.hp * p.n : 0)
  const stack: Array<Uint8Array> = new Array(p.hp + 1), adrs = new Uint8Array(32)
  slhAdrsSetLayer(adrs, layer)
  slhAdrsSetTree(adrs, tree)
  for (let leaf = 0; leaf < leaves; leaf++) {
    slhAdrsSetTypeClear(adrs, SLH_ADRS_WOTS_HASH)
    slhAdrsSetKp(adrs, leaf)
    let node = slhWotsPkGen(hc, skSeed, adrs), hLvl = 0, nIdx = leaf >>> 0
    if (recordAuth && nIdx === ((targetIdx ^ 1) >>> 0)) auth.set(node, 0)
    while ((nIdx & 1) === 1) {
      const left = stack[hLvl]!
      nIdx >>>= 1
      hLvl += 1
      slhAdrsSetTypeClear(adrs, SLH_ADRS_TREE)
      slhAdrsSetChainOrHeight(adrs, hLvl)
      slhAdrsSetHashOrIndex(adrs, nIdx)
      node = slhThashPair(hc, adrs, left, node)
      if (recordAuth && hLvl < p.hp && nIdx === (((targetIdx >>> hLvl) ^ 1) >>> 0)) auth.set(node, hLvl * p.n)
    }
    stack[hLvl] = node
  }
  return { root: new Uint8Array(stack[p.hp]!), auth }
}

const slhXmssPkFromSig = (
  hc: SlhHashCtx, layer: number, tree: bigint, idx: number, sigXmss: Uint8Array, msgN: Uint8Array
): Uint8Array => {
  const { p } = hc, adrs = new Uint8Array(32), wotsBytes = p.wotsLen * p.n
  slhAdrsSetLayer(adrs, layer)
  slhAdrsSetTree(adrs, tree)
  slhAdrsSetKp(adrs, idx)
  let node = slhWotsPkFromSig(hc, sigXmss.subarray(0, wotsBytes), msgN, adrs)
  slhAdrsSetTypeClear(adrs, SLH_ADRS_TREE)
  for (let kLvl = 0; kLvl < p.hp; kLvl++) {
    slhAdrsSetChainOrHeight(adrs, kLvl + 1)
    slhAdrsSetHashOrIndex(adrs, idx >>> (kLvl + 1))
    const authK = sigXmss.subarray(wotsBytes + kLvl * p.n, wotsBytes + (kLvl + 1) * p.n)
    node = ((idx >>> kLvl) & 1) === 0 ? slhThashPair(hc, adrs, node, authK) : slhThashPair(hc, adrs, authK, node)
  }
  return new Uint8Array(node)
}

const slhForsBase2b = (md: Uint8Array, a: number, k: number): Uint32Array => {
  const out = new Uint32Array(k), mask = ((1 << a) - 1) >>> 0
  let inIdx = 0, bits = 0, acc = 0
  for (let outIdx = 0; outIdx < k; outIdx++) {
    while (bits < a) {
      acc = ((acc << 8) | md[inIdx++]!) >>> 0
      bits += 8
    }
    bits -= a
    out[outIdx] = (acc >>> bits) & mask
  }
  return out
}

const slhParseDigest = (p: SlhDsaParamSpec, digest: Uint8Array): { readonly idxTree: bigint; readonly idxLeaf: number } => {
  let tVal = 0n
  for (let i = 0; i < p.treeBytes; i++) tVal = (tVal << 8n) | BigInt(digest[p.mdBytes + i]!)
  const treeBits = p.h - p.hp, treeMask = treeBits === 64 ? MASK64 : (1n << BigInt(treeBits)) - 1n
  let lVal = 0
  for (let i = 0; i < p.leafBytes; i++) lVal = ((lVal << 8) | digest[p.mdBytes + p.treeBytes + i]!) >>> 0
  return { idxTree: tVal & treeMask, idxLeaf: lVal & (((1 << p.hp) - 1) >>> 0) }
}

const slhBuildPrefix = (ctx: Uint8Array): Uint8Array => {
  if (ctx.length > 255) throw new RangeError(`SLH-DSA / SHRINCS context exceeds 255 bytes (${ctx.length})`)
  return concatBytes(new Uint8Array([0, ctx.length]), ctx)
}

const slhKeygenP = (p: SlhDsaParamSpec, seed3n: Uint8Array): { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array } => {
  if (seed3n.length !== 3 * p.n) throw new RangeError(`SLH-DSA seed must be ${3 * p.n} bytes`)
  const skSeed = seed3n.subarray(0, p.n), skPrf = seed3n.subarray(p.n, 2 * p.n), pkSeed = seed3n.subarray(2 * p.n, 3 * p.n)
  const { root } = slhXmssTreeAndAuth(makeSlhHashCtx(p, pkSeed), skSeed, p.d - 1, 0n, 0, false)
  return { publicKey: concatBytes(pkSeed, root), secretKey: concatBytes(skSeed, skPrf, pkSeed, root) }
}

const slhSignDetP = (p: SlhDsaParamSpec, sk: Uint8Array, msg: Uint8Array, ctx: Uint8Array): Uint8Array => {
  if (sk.length !== p.skBytes) throw new RangeError(`SLH-DSA sk must be ${p.skBytes} bytes`)
  const prefix = slhBuildPrefix(ctx), skSeed = sk.subarray(0, p.n), skPrf = sk.subarray(p.n, 2 * p.n)
  const pkSeed = sk.subarray(2 * p.n, 3 * p.n), pkRoot = sk.subarray(3 * p.n, 4 * p.n), hc = makeSlhHashCtx(p, pkSeed)
  const sig = new Uint8Array(p.sigBytes), rBytes = slhPrfMsg(p, skPrf, pkSeed, prefix, msg)
  sig.set(rBytes, 0)
  const digest = slhHMsg(p, rBytes, pkSeed, pkRoot, prefix, msg)
  const forsIndices = slhForsBase2b(digest.subarray(0, p.mdBytes), p.a, p.k)
  let { idxTree, idxLeaf } = slhParseDigest(p, digest)
  const treeSigBytes = (1 + p.a) * p.n, forsRoots = new Uint8Array(p.k * p.n), leaves = 1 << p.a

  for (let treeI = 0; treeI < p.k; treeI++) {
    const baseLeaf = (treeI * leaves) >>> 0, localTarget = forsIndices[treeI]!, off = p.n + treeI * treeSigBytes
    const adrs = new Uint8Array(32), skAdrs = new Uint8Array(32)
    slhAdrsSetTree(adrs, idxTree)
    slhAdrsSetTypeClear(adrs, SLH_ADRS_FORS_TREE)
    slhAdrsSetKp(adrs, idxLeaf)
    slhAdrsSetTree(skAdrs, idxTree)
    slhAdrsSetTypeClear(skAdrs, SLH_ADRS_FORS_PRF)
    slhAdrsSetKp(skAdrs, idxLeaf)
    slhAdrsSetHashOrIndex(skAdrs, baseLeaf + localTarget)
    sig.set(slhThashOne(hc, skAdrs, skSeed), off)

    const authOut = sig.subarray(off + p.n, off + treeSigBytes), stack: Array<Uint8Array> = new Array(p.a + 1)
    for (let leaf = 0; leaf < leaves; leaf++) {
      const gLeaf = (baseLeaf + leaf) >>> 0
      slhAdrsSetHashOrIndex(skAdrs, gLeaf)
      const skLeaf = slhThashOne(hc, skAdrs, skSeed)
      slhAdrsSetChainOrHeight(adrs, 0)
      slhAdrsSetHashOrIndex(adrs, gLeaf)
      let node = slhThashOne(hc, adrs, skLeaf), hLvl = 0, localIdx = leaf >>> 0
      zeroizeBytes(skLeaf)
      if (localIdx === ((localTarget ^ 1) >>> 0)) authOut.set(node, 0)
      while ((localIdx & 1) === 1) {
        const left = stack[hLvl]!
        localIdx >>>= 1
        hLvl += 1
        slhAdrsSetChainOrHeight(adrs, hLvl)
        slhAdrsSetHashOrIndex(adrs, ((baseLeaf >>> hLvl) + localIdx) >>> 0)
        node = slhThashPair(hc, adrs, left, node)
        if (hLvl < p.a && localIdx === (((localTarget >>> hLvl) ^ 1) >>> 0)) authOut.set(node, hLvl * p.n)
      }
      stack[hLvl] = node
    }
    forsRoots.set(stack[p.a]!, treeI * p.n)
  }

  const rootsAdrs = new Uint8Array(32)
  slhAdrsSetTree(rootsAdrs, idxTree)
  slhAdrsSetTypeClear(rootsAdrs, SLH_ADRS_FORS_ROOTS)
  slhAdrsSetKp(rootsAdrs, idxLeaf)
  let curMsg = slhThashTl(hc, rootsAdrs, forsRoots)

  const htBase = p.n + p.k * treeSigBytes, xmssBytes = (p.wotsLen + p.hp) * p.n, wotsBytes = p.wotsLen * p.n
  const leafMask = (1n << BigInt(p.hp)) - 1n
  for (let j = 0; j < p.d; j++) {
    const layerOff = htBase + j * xmssBytes, wAdrs = new Uint8Array(32)
    slhAdrsSetLayer(wAdrs, j)
    slhAdrsSetTree(wAdrs, idxTree)
    slhAdrsSetKp(wAdrs, idxLeaf)
    sig.set(slhWotsSign(hc, skSeed, curMsg, wAdrs), layerOff)
    const { root, auth } = slhXmssTreeAndAuth(hc, skSeed, j, idxTree, idxLeaf, true)
    sig.set(auth, layerOff + wotsBytes)
    curMsg = root
    if (j + 1 < p.d) {
      idxLeaf = Number(idxTree & leafMask) >>> 0
      idxTree >>= BigInt(p.hp)
    }
  }
  return sig
}

const slhVerifyP = (p: SlhDsaParamSpec, pk: Uint8Array, msg: Uint8Array, sig: Uint8Array, ctx: Uint8Array): boolean => {
  if (pk.length !== p.pkBytes || sig.length !== p.sigBytes || ctx.length > 255) return false
  const prefix = slhBuildPrefix(ctx), pkSeed = pk.subarray(0, p.n), pkRoot = pk.subarray(p.n, 2 * p.n), hc = makeSlhHashCtx(p, pkSeed)
  const digest = slhHMsg(p, sig.subarray(0, p.n), pkSeed, pkRoot, prefix, msg)
  let { idxTree, idxLeaf } = slhParseDigest(p, digest)
  const indices = slhForsBase2b(digest.subarray(0, p.mdBytes), p.a, p.k)
  const treeSigBytes = (1 + p.a) * p.n, forsBytes = p.k * treeSigBytes, sigFors = sig.subarray(p.n, p.n + forsBytes)
  const leaves = (1 << p.a) >>> 0, forsRoots = new Uint8Array(p.k * p.n), adrs = new Uint8Array(32)
  slhAdrsSetTree(adrs, idxTree)
  slhAdrsSetTypeClear(adrs, SLH_ADRS_FORS_TREE)
  slhAdrsSetKp(adrs, idxLeaf)

  for (let i = 0; i < p.k; i++) {
    const idx = indices[i]!, tsig = sigFors.subarray(i * treeSigBytes, (i + 1) * treeSigBytes)
    let gIdx = (i * leaves + idx) >>> 0
    slhAdrsSetChainOrHeight(adrs, 0)
    slhAdrsSetHashOrIndex(adrs, gIdx)
    let node = slhThashOne(hc, adrs, tsig.subarray(0, p.n))
    for (let j = 0; j < p.a; j++) {
      slhAdrsSetChainOrHeight(adrs, j + 1)
      gIdx >>>= 1
      slhAdrsSetHashOrIndex(adrs, gIdx)
      const authJ = tsig.subarray((1 + j) * p.n, (2 + j) * p.n)
      node = ((idx >>> j) & 1) === 0 ? slhThashPair(hc, adrs, node, authJ) : slhThashPair(hc, adrs, authJ, node)
    }
    forsRoots.set(node, i * p.n)
  }

  const rootsAdrs = new Uint8Array(adrs)
  slhAdrsSetTypeClear(rootsAdrs, SLH_ADRS_FORS_ROOTS)
  slhAdrsSetKp(rootsAdrs, idxLeaf)
  let curNode: Uint8Array = slhThashTl(hc, rootsAdrs, forsRoots)
  const htBase = p.n + forsBytes, xmssBytes = (p.wotsLen + p.hp) * p.n, leafMask = (1n << BigInt(p.hp)) - 1n
  for (let j = 0; j < p.d; j++) {
    curNode = slhXmssPkFromSig(hc, j, idxTree, idxLeaf, sig.subarray(htBase + j * xmssBytes, htBase + (j + 1) * xmssBytes), curNode)
    idxLeaf = Number(idxTree & leafMask) >>> 0
    idxTree >>= BigInt(p.hp)
  }
  return constantTimeEqual(curNode, pkRoot)
}

export const slhDsaKeygen = (
  alg: number, seed3n?: Uint8Array
): { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array } => {
  const p = slhDsaParams(alg), seed = seed3n ? new Uint8Array(seed3n) : randomBytes(3 * p.n)
  try { return slhKeygenP(p, seed) } finally { if (!seed3n) zeroizeBytes(seed) }
}

export const slhDsaSignDet = (alg: number, sk: Uint8Array, msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)): Uint8Array =>
  slhSignDetP(slhDsaParams(alg), sk, msg, ctx)

export const slhDsaVerify = (alg: number, pk: Uint8Array, msg: Uint8Array, sig: Uint8Array, ctx: Uint8Array = new Uint8Array(0)): boolean =>
  slhVerifyP(slhDsaParams(alg), pk, msg, sig, ctx)

export const SHRINCS_PK_BYTES = 32 as const
export const SHRINCS_SK_BYTES = 80 as const
export const SHRINCS_SEED_BYTES = 48 as const
export const SHRINCS_MODE_STATEFUL = 0x01 as const
export const SHRINCS_MODE_STATELESS = 0x02 as const
export const SHRINCS_XMSS_LEAVES = 16 as const
export const SHRINCS_STATEFUL_SIG_BYTES = 659 as const
export const SHRINCS_STATELESS_SIG_BYTES = 4_321 as const
/**
 * Maximum stateless fallback signatures permitted under one static SHRINCS key
 * (`h = 18, d = 3, k = 16, a = 8`) before multi-hit FORS bin occupancy reduces
 * classical security below 127 bits (`q_s <= 256`, `mu = 2^-10`; `shrincs.coax`).
 */
export const SHRINCS_MAX_STATELESS_SIGS = 256 as const

/**
 * Canonical nonzero NUMS XMSS root (`SHA256("SHRINCS.closed.xmss.v1")[0..16]`)
 * permanently closing `mode = 0x01` stateful signing for stateless-only backup
 * and HSM keys (`shrincs.coax`).
 */
export const SHRINCS_CLOSED_XMSS_ROOT: Uint8Array = sha256Bytes(utf8Encode("SHRINCS.closed.xmss.v1")).slice(0, 16)

const SHRINCS_XMSS_LAYER = 0x5348_5201, SHRINCS_ADRS_DUAL_ROOT = 7
const SHRINCS_XMSS_PARAMS: SlhDsaParamSpec = {
  isShake: false, n: 16, h: 4, d: 1, hp: 4, a: 4, k: 1, wotsLen: 35, m: 16,
  mdBytes: 16, treeBytes: 0, leafBytes: 1, pkBytes: 32, skBytes: 64, sigBytes: 624
}
const SHRINCS_STATELESS_PARAMS: SlhDsaParamSpec = {
  isShake: false, n: 16, h: 18, d: 3, hp: 6, a: 8, k: 16, wotsLen: 35, m: 20,
  mdBytes: 16, treeBytes: 2, leafBytes: 2, pkBytes: 32, skBytes: 64, sigBytes: 4288
}

export interface ShrincsSigningState {
  initialized: boolean
  tainted: boolean
  nextLeaf: number
  statelessUsed: number
}

export const createFreshShrincsState = (): ShrincsSigningState => ({
  initialized: true,
  tainted: false,
  nextLeaf: 0,
  statelessUsed: 0
})

export const markRestoredShrincsState = (state: ShrincsSigningState): ShrincsSigningState => {
  state.initialized = true
  state.tainted = true
  state.nextLeaf = SHRINCS_XMSS_LEAVES
  state.statelessUsed = 0
  return state
}

export const shrincsIsClosedXmssRoot = (root16: Uint8Array): boolean =>
  root16.length === 16 && constantTimeEqual(root16, SHRINCS_CLOSED_XMSS_ROOT)

const shrincsDualRoot = (pkSeed16: Uint8Array, rootXmss16: Uint8Array, rootSlh16: Uint8Array): Uint8Array => {
  const adrs = new Uint8Array(32)
  slhAdrsSetLayer(adrs, SHRINCS_XMSS_LAYER)
  slhAdrsSetTypeClear(adrs, SHRINCS_ADRS_DUAL_ROOT)
  return new Uint8Array(slhThashPair(makeSlhHashCtx(SHRINCS_XMSS_PARAMS, pkSeed16), adrs, rootXmss16, rootSlh16))
}

const shrincsStatefulMsg16 = (r16: Uint8Array, pk32: Uint8Array, leafIdx: number, prefix: Uint8Array, msg: Uint8Array): Uint8Array =>
  sha256Bytes(utf8Encode("SHRINCS.stateful.msg.v1"), r16, pk32, writeU16Be(leafIdx), prefix, msg).subarray(0, 16)

export const shrincsKeygen = (seed48?: Uint8Array): { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array } => {
  const seed = seed48 ? new Uint8Array(seed48) : randomBytes(SHRINCS_SEED_BYTES)
  if (seed.length !== SHRINCS_SEED_BYTES) throw new RangeError("SHRINCS seed must be 48 bytes")
  try {
    const skSeed = seed.subarray(0, 16), pkSeed = seed.subarray(32, 48)
    const { root: rootXmss } = slhXmssTreeAndAuth(makeSlhHashCtx(SHRINCS_XMSS_PARAMS, pkSeed), skSeed, SHRINCS_XMSS_LAYER, 0n, 0, false)
    const slhKp = slhKeygenP(SHRINCS_STATELESS_PARAMS, seed)
    zeroizeBytes(slhKp.secretKey)
    const rootSlh = slhKp.publicKey.subarray(16, 32)
    return { publicKey: concatBytes(pkSeed, shrincsDualRoot(pkSeed, rootXmss, rootSlh)), secretKey: concatBytes(seed, rootXmss, rootSlh) }
  } finally {
    if (!seed48) zeroizeBytes(seed)
  }
}

export const shrincsKeygenStatelessOnly = (
  seed48?: Uint8Array
): { readonly publicKey: Uint8Array; readonly secretKey: Uint8Array } => {
  const seed = seed48 ? new Uint8Array(seed48) : randomBytes(SHRINCS_SEED_BYTES)
  if (seed.length !== SHRINCS_SEED_BYTES) throw new RangeError("SHRINCS seed must be 48 bytes")
  try {
    const pkSeed = seed.subarray(32, 48)
    const slhKp = slhKeygenP(SHRINCS_STATELESS_PARAMS, seed)
    zeroizeBytes(slhKp.secretKey)
    const rootSlh = slhKp.publicKey.subarray(16, 32)
    return {
      publicKey: concatBytes(pkSeed, shrincsDualRoot(pkSeed, SHRINCS_CLOSED_XMSS_ROOT, rootSlh)),
      secretKey: concatBytes(seed, SHRINCS_CLOSED_XMSS_ROOT, rootSlh)
    }
  } finally {
    if (!seed48) zeroizeBytes(seed)
  }
}

export const shrincsPkIsStatelessOnly = (pk32: Uint8Array, rootSlh16: Uint8Array): boolean =>
  pk32.length === SHRINCS_PK_BYTES &&
  rootSlh16.length === 16 &&
  constantTimeEqual(shrincsDualRoot(pk32.subarray(0, 16), SHRINCS_CLOSED_XMSS_ROOT, rootSlh16), pk32.subarray(16, 32))

export const shrincsSignStateful = (
  state: ShrincsSigningState, sk80: Uint8Array, msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)
): Uint8Array => {
  if (sk80.length !== SHRINCS_SK_BYTES) throw new RangeError("SHRINCS sk must be 80 bytes")
  if (!state.initialized || state.tainted || state.nextLeaf >= SHRINCS_XMSS_LEAVES) {
    throw new Error("SHRINCS stateful signing refused: uninitialized, tainted, or leaf-exhausted state")
  }
  const rootXmss = sk80.subarray(48, 64)
  if (shrincsIsClosedXmssRoot(rootXmss)) {
    throw new Error("SHRINCS stateful signing refused: key is stateless-only (SHRINCS_CLOSED_XMSS_ROOT)")
  }
  const prefix = slhBuildPrefix(ctx), leafIdx = state.nextLeaf++
  const skSeed = sk80.subarray(0, 16), skPrf = sk80.subarray(16, 32), pkSeed = sk80.subarray(32, 48)
  const rootSlh = sk80.subarray(64, 80)
  const pk32 = concatBytes(pkSeed, shrincsDualRoot(pkSeed, rootXmss, rootSlh)), optRand = new Uint8Array(pkSeed)
  optRand[0] = optRand[0]! ^ (leafIdx & 0xff)
  const r16 = slhPrfMsg(SHRINCS_XMSS_PARAMS, skPrf, optRand, prefix, msg)
  const m16 = shrincsStatefulMsg16(r16, pk32, leafIdx, prefix, msg)
  const hc = makeSlhHashCtx(SHRINCS_XMSS_PARAMS, pkSeed), wAdrs = new Uint8Array(32)
  slhAdrsSetLayer(wAdrs, SHRINCS_XMSS_LAYER)
  slhAdrsSetKp(wAdrs, leafIdx)
  const wotsSig = slhWotsSign(hc, skSeed, m16, wAdrs)
  const { root: chkRoot, auth } = slhXmssTreeAndAuth(hc, skSeed, SHRINCS_XMSS_LAYER, 0n, leafIdx, true)
  if (!constantTimeEqual(chkRoot, rootXmss)) throw new Error("SHRINCS fault self-check failed")
  return concatBytes(new Uint8Array([SHRINCS_MODE_STATEFUL, 0, leafIdx & 0xff]), r16, rootSlh, wotsSig, auth)
}

/**
 * Low-level stateless SLH-DSA fallback signer (`4,321 B`). Callers without
 * `ShrincsSigningState` MUST enforce `<= SHRINCS_MAX_STATELESS_SIGS` (`256`)
 * signatures per key; stateful/enclave callers should prefer `shrincsSignStatelessBounded` or `shrincsSignAuto`.
 */
export const shrincsSignStateless = (sk80: Uint8Array, msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)): Uint8Array => {
  if (sk80.length !== SHRINCS_SK_BYTES) throw new RangeError("SHRINCS sk must be 80 bytes")
  const skSlh = concatBytes(sk80.subarray(0, 48), sk80.subarray(64, 80))
  try {
    return concatBytes(
      new Uint8Array([SHRINCS_MODE_STATELESS]), sk80.subarray(48, 64), sk80.subarray(64, 80),
      slhSignDetP(SHRINCS_STATELESS_PARAMS, skSlh, msg, ctx)
    )
  } finally {
    zeroizeBytes(skSlh)
  }
}

export const shrincsSignStatelessBounded = (
  state: ShrincsSigningState, sk80: Uint8Array, msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)
): Uint8Array => {
  if (!state.initialized) {
    throw new Error("SHRINCS stateless signing refused: ShrincsSigningState is uninitialized")
  }
  if (!Number.isInteger(state.statelessUsed) || state.statelessUsed < 0 || state.statelessUsed >= SHRINCS_MAX_STATELESS_SIGS) {
    throw new Error(
      `SHRINCS stateless signing refused: key reached SHRINCS_MAX_STATELESS_SIGS (${SHRINCS_MAX_STATELESS_SIGS}); rotate key`
    )
  }
  state.statelessUsed += 1
  return shrincsSignStateless(sk80, msg, ctx)
}

export const shrincsSignAuto = (
  state: ShrincsSigningState, sk80: Uint8Array, msg: Uint8Array, ctx: Uint8Array = new Uint8Array(0)
): Uint8Array => {
  if (!state.initialized) {
    throw new Error("SHRINCS signing refused: ShrincsSigningState is uninitialized")
  }
  if (sk80.length !== SHRINCS_SK_BYTES) throw new RangeError("SHRINCS sk must be 80 bytes")
  return !state.tainted && state.nextLeaf < SHRINCS_XMSS_LEAVES && !shrincsIsClosedXmssRoot(sk80.subarray(48, 64))
    ? shrincsSignStateful(state, sk80, msg, ctx)
    : shrincsSignStatelessBounded(state, sk80, msg, ctx)
}

export const shrincsVerify = (pk32: Uint8Array, msg: Uint8Array, sig: Uint8Array, ctx: Uint8Array = new Uint8Array(0)): boolean => {
  if (pk32.length !== SHRINCS_PK_BYTES || sig.length < 1 || ctx.length > 255) return false
  if (sig[0] === SHRINCS_MODE_STATEFUL) {
    if (sig.length !== SHRINCS_STATEFUL_SIG_BYTES || sig[1] !== 0 || sig[2]! >= SHRINCS_XMSS_LEAVES) return false
    const leafIdx = sig[2]!, m16 = shrincsStatefulMsg16(sig.subarray(3, 19), pk32, leafIdx, slhBuildPrefix(ctx), msg)
    const candXmss = slhXmssPkFromSig(makeSlhHashCtx(SHRINCS_XMSS_PARAMS, pk32.subarray(0, 16)), SHRINCS_XMSS_LAYER, 0n, leafIdx, sig.subarray(35, 659), m16)
    if (shrincsIsClosedXmssRoot(candXmss)) return false
    return constantTimeEqual(shrincsDualRoot(pk32.subarray(0, 16), candXmss, sig.subarray(19, 35)), pk32.subarray(16, 32))
  }
  if (sig[0] === SHRINCS_MODE_STATELESS) {
    if (sig.length !== SHRINCS_STATELESS_SIG_BYTES) return false
    if (!constantTimeEqual(shrincsDualRoot(pk32.subarray(0, 16), sig.subarray(1, 17), sig.subarray(17, 33)), pk32.subarray(16, 32))) return false
    return slhVerifyP(SHRINCS_STATELESS_PARAMS, concatBytes(pk32.subarray(0, 16), sig.subarray(17, 33)), msg, sig.subarray(33, 4321), ctx)
  }
  return false
}

// ---------------------------------------------------------------------------
// RFC 6979 P-256 ECDSA & Multi-Algorithm OACI Signatures (`oaci-sign.coax`)
// ---------------------------------------------------------------------------

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n

const beToBigInt = (b: Uint8Array): bigint => {
  let v = 0n
  for (let i = 0; i < b.length; i++) v = (v << 8n) | BigInt(b[i]!)
  return v
}
const bigIntToBe32 = (v: bigint): Uint8Array => {
  const out = new Uint8Array(32)
  let x = v
  for (let i = 31; i >= 0; i--) { out[i] = Number(x & 0xffn); x >>= 8n }
  return out
}
const modPos = (a: bigint, m: bigint): bigint => {
  const r = a % m
  return r >= 0n ? r : r + m
}
const modInvN = (a: bigint, m: bigint): bigint => {
  let oldR = modPos(a, m), r = m, oldS = 1n, s = 0n
  while (r !== 0n) {
    const q = oldR / r, nextR = oldR - q * r, nextS = oldS - q * s
    oldR = r; r = nextR; oldS = s; s = nextS
  }
  if (oldR !== 1n) throw new Error("Non-invertible scalar mod P-256 order")
  return modPos(oldS, m)
}

export const signP256EcdsaDigest = (secretKey32: Uint8Array, digest32: Uint8Array): Uint8Array => {
  if (secretKey32.length !== 32 || digest32.length !== 32) throw new RangeError("signP256EcdsaDigest requires 32B inputs")
  const d = beToBigInt(secretKey32)
  if (d < 1n || d >= P256_N) throw new RangeError("Invalid P-256 secret scalar")
  const z = modPos(beToBigInt(digest32), P256_N), h1 = bigIntToBe32(z)
  let v: Uint8Array = new Uint8Array(32).fill(0x01), k: Uint8Array = new Uint8Array(32).fill(0x00)
  try {
    k = hmacSha256(k, concatBytes(v, new Uint8Array([0x00]), secretKey32, h1))
    v = hmacSha256(k, v)
    k = hmacSha256(k, concatBytes(v, new Uint8Array([0x01]), secretKey32, h1))
    v = hmacSha256(k, v)
    while (true) {
      v = hmacSha256(k, v)
      const kScalar = beToBigInt(v)
      if (kScalar >= 1n && kScalar < P256_N) {
        const kPub65 = p256PublicFromSecret(v)
        const r = modPos(beToBigInt(kPub65.subarray(1, 33)), P256_N)
        const s = modPos(modInvN(kScalar, P256_N) * modPos(z + r * d, P256_N), P256_N)
        if (r !== 0n && s !== 0n) return concatBytes(bigIntToBe32(r), bigIntToBe32(s))
      }
      k = hmacSha256(k, concatBytes(v, new Uint8Array([0x00])))
      v = hmacSha256(k, v)
    }
  } finally {
    zeroizeBytes(v)
    zeroizeBytes(k)
  }
}

export const OACI_SIG_P256_LEGACY = 0x00 as const
export const OACI_SIG_HASH_SLHDSA_256S = 0x01 as const
/**
 * Dual-mode SHRINCS signature (`shrincs.coax`): bounded to `<= 16` stateful (`659 B`)
 * plus `<= SHRINCS_MAX_STATELESS_SIGS` (`256`) stateless (`4,321 B`) signatures per
 * enclave epoch key; rotate epoch keys before exhaustion or use `OACI_SIG_HYBRID_P256_MLDSA87` / `OACI_SIG_HASH_SLHDSA_256S` for unbounded per-request receipts.
 */
export const OACI_SIG_HASH_SHRINCS = 0x02 as const
export const OACI_SIG_HYBRID_P256_MLDSA87 = 0x03 as const
export const OACI_HYBRID_MLDSA87_SIG_BYTES = 4_691 as const

export type OaciSigAlgId =
  | typeof OACI_SIG_P256_LEGACY
  | typeof OACI_SIG_HASH_SLHDSA_256S
  | typeof OACI_SIG_HASH_SHRINCS
  | typeof OACI_SIG_HYBRID_P256_MLDSA87

export const OACI_USAGE_CTX_BYTES = utf8Encode("openagents.oaci.usage.v1")
export const OACI_ATT_V2_CTX_BYTES = utf8Encode("openagents.att.v2")

export const oaciReceiptSigFamilyMask = (sigAlg: number): number => {
  if (sigAlg === OACI_SIG_P256_LEGACY) return CRYPTO_FAMILY_CLASSICAL_ECC
  if (sigAlg === OACI_SIG_HASH_SLHDSA_256S || sigAlg === OACI_SIG_HASH_SHRINCS) return CRYPTO_FAMILY_HASH_SYMMETRIC
  if (sigAlg === OACI_SIG_HYBRID_P256_MLDSA87) return CRYPTO_FAMILY_CLASSICAL_ECC | CRYPTO_FAMILY_STRUCTURED_LATTICE
  return 0
}

export const oaciAdmitReceiptSig = (
  atLevelRank: number, requirePqReceipt: boolean, bannedFamilyMask: number, sigAlg: number
): boolean => {
  if (!Number.isInteger(atLevelRank) || atLevelRank < 1 || atLevelRank > 6) return false
  const banned = bannedFamilyMask >>> 0
  if ((banned & ~CRYPTO_FAMILY_KNOWN_MASK) !== 0) return false
  const survivingAll = oaciReceiptSigFamilyMask(sigAlg) & ~banned
  if (survivingAll === 0) return false
  if (atLevelRank >= 2 || requirePqReceipt) return (survivingAll & ~CRYPTO_FAMILY_CLASSICAL_ECC) !== 0
  return true
}

const finishReasonCode = (finishReason: string | number): number => {
  if (typeof finishReason === "number" && Number.isInteger(finishReason) && finishReason >= 0 && finishReason <= 3) return finishReason
  if (finishReason === "stop") return 0
  if (finishReason === "length") return 1
  if (finishReason === "tool_calls") return 2
  if (finishReason === "error") return 3
  throw new RangeError(`Invalid OACI finish_reason: ${String(finishReason)}`)
}

const tierNameOrRankToCode = (atLevel: string | number): number => {
  if (typeof atLevel === "number" && Number.isInteger(atLevel) && atLevel >= 1 && atLevel <= 6) return atLevel
  const map: Record<string, number> = {
    open: 1, "hardened-os": 2, "measured-bare-metal": 3, tee: 4, "tee-gpu": 5, "tee-cloud": 6
  }
  const rank = map[String(atLevel)]
  if (rank !== undefined) return rank
  throw new RangeError(`Invalid OACI at_level: ${String(atLevel)}`)
}

const toBytes32 = (v: Uint8Array | string): Uint8Array => {
  const b = typeof v === "string" ? hexToBytes(v) : v
  if (b.length !== 32) throw new RangeError(`Expected 32 bytes (got ${b.length})`)
  return b
}

export interface OaciBlindUsageDigestInput {
  readonly request_id: string | Uint8Array
  readonly routing_aad_sha256: string | Uint8Array
  readonly at_level: string | number
  readonly model_merkle_root: string | Uint8Array
  readonly lora_sha256: string | Uint8Array | null
  readonly prompt_tokens: number | bigint
  readonly completion_tokens: number | bigint
  readonly cached_tokens: number | bigint
  readonly finish_reason: string | number
  readonly chunk_count: number | bigint
  readonly frames_sha256: string | Uint8Array
  readonly sealed_usage_sha256: string | Uint8Array
  readonly logit_commit_sha256: string | Uint8Array | null
  readonly issued_at_ms: number | bigint
}

export const computeOaciBlindUsageDigest = (u: OaciBlindUsageDigestInput): Uint8Array => {
  const reqId = typeof u.request_id === "string" ? utf8Encode(u.request_id) : u.request_id
  if (reqId.length === 0 || reqId.length > 64) throw new RangeError("OACI request_id must be 1..64 UTF-8 bytes")
  const hasLora = u.lora_sha256 !== null && u.lora_sha256 !== undefined
  const hasLogit = u.logit_commit_sha256 !== null && u.logit_commit_sha256 !== undefined
  return sha256Bytes(
    OACI_USAGE_CTX_BYTES, new Uint8Array([0]), writeU32Be(reqId.length), reqId,
    toBytes32(u.routing_aad_sha256), new Uint8Array([tierNameOrRankToCode(u.at_level)]),
    toBytes32(u.model_merkle_root), new Uint8Array([hasLora ? 1 : 0]),
    hasLora ? toBytes32(u.lora_sha256!) : new Uint8Array(32),
    writeU64Be(u.prompt_tokens), writeU64Be(u.completion_tokens), writeU64Be(u.cached_tokens),
    new Uint8Array([finishReasonCode(u.finish_reason)]), writeU64Be(u.chunk_count),
    toBytes32(u.frames_sha256), toBytes32(u.sealed_usage_sha256),
    new Uint8Array([hasLogit ? 1 : 0]), hasLogit ? toBytes32(u.logit_commit_sha256!) : new Uint8Array(32),
    writeU64Be(u.issued_at_ms)
  )
}

export type OaciDigestSignerInput =
  | { readonly sigAlg: typeof OACI_SIG_P256_LEGACY; readonly p256SecretKey32: Uint8Array }
  | { readonly sigAlg: typeof OACI_SIG_HASH_SLHDSA_256S; readonly slhAlg?: number | undefined; readonly slhSecretKey: Uint8Array }
  | { readonly sigAlg: typeof OACI_SIG_HASH_SHRINCS; readonly shrincsState: ShrincsSigningState; readonly shrincsSecretKey80: Uint8Array }
  | { readonly sigAlg: typeof OACI_SIG_HYBRID_P256_MLDSA87; readonly p256SecretKey32: Uint8Array; readonly mldsa87SecretKey4896: Uint8Array }

export interface OaciDigestVerifierKeys {
  readonly p256PublicKey65?: Uint8Array | undefined
  readonly slhAlg?: number | undefined
  readonly slhPublicKey?: Uint8Array | undefined
  readonly shrincsPublicKey32?: Uint8Array | undefined
  readonly mldsa87PublicKey2592?: Uint8Array | undefined
}

const inferSlhAlgFromSignature = (sigLen: number, pkLen: number): number | null => {
  if (sigLen === 29792 && pkLen === 64) return SLH_ALG_SHA2_256S
  if (sigLen === 17088 && pkLen === 32) return SLH_ALG_SHA2_128F
  if (sigLen === 7856 && pkLen === 32) return SLH_ALG_SHA2_128S
  if (sigLen === 49856 && pkLen === 64) return SLH_ALG_SHA2_256F
  if (sigLen === 16224 && pkLen === 48) return SLH_ALG_SHA2_192S
  if (sigLen === 35664 && pkLen === 48) return SLH_ALG_SHA2_192F
  return null
}

export const signOaciDigest = (digest32: Uint8Array, ctx: Uint8Array, signer: OaciDigestSignerInput): Uint8Array => {
  if (digest32.length !== 32 || ctx.length > 255) throw new RangeError("signOaciDigest invalid digest/ctx")
  switch (signer.sigAlg) {
    case OACI_SIG_P256_LEGACY:
      return signP256EcdsaDigest(signer.p256SecretKey32, digest32)
    case OACI_SIG_HASH_SLHDSA_256S:
      return slhDsaSignDet(signer.slhAlg ?? SLH_ALG_SHA2_256S, signer.slhSecretKey, digest32, ctx)
    case OACI_SIG_HASH_SHRINCS:
      return shrincsSignAuto(signer.shrincsState, signer.shrincsSecretKey80, digest32, ctx)
    case OACI_SIG_HYBRID_P256_MLDSA87:
      return concatBytes(
        signP256EcdsaDigest(signer.p256SecretKey32, digest32),
        mldsaSignExt(87, signer.mldsa87SecretKey4896, digest32, ctx, new Uint8Array(32))
      )
  }
}

export const verifyOaciDigest = (
  digest32: Uint8Array, ctx: Uint8Array, sigAlg: number, signature: Uint8Array, keys: OaciDigestVerifierKeys
): boolean => {
  if (digest32.length !== 32 || ctx.length > 255) return false
  if (sigAlg === OACI_SIG_P256_LEGACY) {
    return Boolean(keys.p256PublicKey65 && signature.length === 64 && verifyP256EcdsaDigest(digest32, keys.p256PublicKey65, signature))
  }
  if (sigAlg === OACI_SIG_HASH_SLHDSA_256S) {
    if (!keys.slhPublicKey) return false
    const alg = keys.slhAlg ?? inferSlhAlgFromSignature(signature.length, keys.slhPublicKey.length)
    return alg !== null && slhDsaVerify(alg, keys.slhPublicKey, digest32, signature, ctx)
  }
  if (sigAlg === OACI_SIG_HASH_SHRINCS) {
    return Boolean(keys.shrincsPublicKey32 && shrincsVerify(keys.shrincsPublicKey32, digest32, signature, ctx))
  }
  if (sigAlg === OACI_SIG_HYBRID_P256_MLDSA87) {
    if (!keys.p256PublicKey65 || !keys.mldsa87PublicKey2592 || signature.length !== OACI_HYBRID_MLDSA87_SIG_BYTES) return false
    return (
      verifyP256EcdsaDigest(digest32, keys.p256PublicKey65, signature.subarray(0, 64)) &&
      mldsaVerifyExt(87, keys.mldsa87PublicKey2592, digest32, signature.subarray(64, OACI_HYBRID_MLDSA87_SIG_BYTES), ctx)
    )
  }
  return false
}

export const encodeOaciBlindReceiptFrame = (
  sigAlg: number, sigBytes: Uint8Array, maxSigBytes: number = OACI_BLIND_MAX_RECEIPT_SIG
): Uint8Array => {
  if (oaciReceiptSigFamilyMask(sigAlg) === 0 || sigBytes.length <= 0 || sigBytes.length > maxSigBytes) {
    throw new RangeError(`Invalid OACI blind receipt frame sigAlg=0x${sigAlg.toString(16)} len=${sigBytes.length}`)
  }
  return concatBytes(new Uint8Array([sigAlg & 0xff]), writeU16Be(sigBytes.length), sigBytes)
}

export const decodeOaciBlindReceiptFrame = (
  frame: Uint8Array, maxSigBytes: number = OACI_BLIND_MAX_RECEIPT_SIG
): { readonly sigAlg: OaciSigAlgId; readonly signature: Uint8Array } => {
  if (frame.length < 3) throw new Error("OACI blind receipt frame truncated")
  const sigAlg = frame[0]!
  if (oaciReceiptSigFamilyMask(sigAlg) === 0) throw new Error(`Unknown OACI receipt sigAlg: 0x${sigAlg.toString(16)}`)
  const sigLen = readU16Be(frame, 1)
  if (sigLen <= 0 || sigLen > maxSigBytes || frame.length !== 3 + sigLen) {
    throw new Error(`Invalid OACI blind receipt signature length ${sigLen}`)
  }
  return { sigAlg: sigAlg as OaciSigAlgId, signature: frame.slice(3, 3 + sigLen) }
}

// ---------------------------------------------------------------------------
// Single-Frame Coax `oaci-kem.coax` Box & Metadata-Blind OACI PQ3 Stream AEAD
// ---------------------------------------------------------------------------

export const OACI_MAX_BOX_PLAIN_BYTES = 4_096 as const
export const OACI_CELL_TYPE_DATA = 0x01 as const
export const OACI_CELL_TYPE_DECOY = 0x02 as const
export const OACI_CELL_TYPE_RECEIPT = 0x03 as const
export const OACI_BLIND_MAX_RECEIPT_SIG = 1_780 as const
export type OaciSphinxCellType = typeof OACI_CELL_TYPE_DATA | typeof OACI_CELL_TYPE_DECOY | typeof OACI_CELL_TYPE_RECEIPT

export interface SealOaciRequestBoxOptions {
  readonly suiteId: typeof OA3E_SUITE_MLKEM768_XCHACHA20 | typeof OA3E_SUITE_MLKEM1024_XCHACHA20 | typeof OA3E_SUITE_ORTHOGONAL_XCP
  readonly recipientPublicKey: Uint8Array; readonly aad: Uint8Array | string
  readonly epochId?: bigint | number | undefined; readonly objectId?: Uint8Array | undefined
  readonly extraFlags?: number | undefined; readonly hwPskPublicKey?: Uint8Array | undefined
  readonly oobPsk32?: Uint8Array | undefined; readonly randBytes?: Uint8Array | undefined
  readonly hwEphemeralSecretKey32?: Uint8Array | undefined
}

export const sealOaciRequestBox = (
  plaintext: Uint8Array, options: SealOaciRequestBoxOptions
): { readonly box: Uint8Array; readonly subkeys: OaciDerivedSubkeys } => {
  if (plaintext.length > OACI_MAX_BOX_PLAIN_BYTES) throw new RangeError("OACI request box plaintext exceeds 4096 bytes")
  const extraFlags = options.extraFlags ?? 0
  if ((extraFlags & ~OA3E_FLAGS_KNOWN_MASK) !== 0 || (extraFlags & (OA3E_FLAG_HW_PSK | OA3E_FLAG_OOB_PSK)) !== 0) {
    throw new Error(`Invalid extraFlags in sealOaciRequestBox: 0x${extraFlags.toString(16)}`)
  }
  const hasHw = options.hwPskPublicKey !== undefined && options.hwPskPublicKey.length > 0
  const hasOob = options.oobPsk32 !== undefined && options.oobPsk32.length > 0
  if (options.suiteId === OA3E_SUITE_MLKEM768_XCHACHA20 && (hasHw || hasOob || extraFlags !== 0)) {
    throw new Error("Tier 1 suite 0x0201 request box forbids HW_PSK, OOB_PSK, and extraFlags")
  }
  const objectId = options.objectId ? new Uint8Array(options.objectId) : randomBytes(16)
  if (objectId.length !== 16) throw new RangeError("OACI request box objectId must be 16 bytes")
  const aadBytes = normalizeOa3eAad(options.aad), aadSha256 = sha256Bytes(aadBytes)
  const flags = extraFlags | (hasHw ? OA3E_FLAG_HW_PSK : 0) | (hasOob ? OA3E_FLAG_OOB_PSK : 0)
  const hdr39 = encodeOa3eHeader({ suiteId: options.suiteId, epochId: BigInt(options.epochId ?? 1), objectId, chunkSize: OACI_MAX_BOX_PLAIN_BYTES, flags, recipientCount: 1 })
  let ephP256: Uint8Array | undefined, zHw: Uint8Array | undefined
  let pskEff: Uint8Array | undefined, ssMaster: Uint8Array | undefined, ssComb: Uint8Array | undefined
  try {
    if (hasHw) {
      if (!isValidP256PublicKey(options.hwPskPublicKey!)) throw new Error("Invalid 65-byte P-256 hwPskPublicKey")
      const hwSk = options.hwEphemeralSecretKey32 ? new Uint8Array(options.hwEphemeralSecretKey32) : p256GenerateKeyPair().secretKey
      try { ephP256 = p256PublicFromSecret(hwSk); zHw = p256Ecdh(hwSk, options.hwPskPublicKey!) } finally { zeroizeBytes(hwSk) }
    }
    pskEff = resolveOaciEffectivePsk(hasHw, zHw, hasOob, options.oobPsk32)
    if (options.suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
      const rand136 = options.randBytes ? new Uint8Array(options.randBytes) : randomBytes(136)
      if (rand136.length !== 136) throw new RangeError("0x0301 randBytes must be 136 bytes")
      const enc = oaciOrthoXmhEncaps(options.recipientPublicKey, { rand112: rand136.subarray(0, 112), psk32: pskEff })
      ssComb = enc.sharedSecret
      const th = computeOaciTranscriptHash({
        headerBytes: hdr39, aad: aadBytes, recipientPublicKey: options.recipientPublicKey,
        hwPskPublicKey: hasHw ? options.hwPskPublicKey : undefined,
        ephemeralX25519Pub: enc.capsule.subarray(0, 32), mlkemCiphertext: enc.capsule.subarray(32), ephemeralP256Pub: ephP256
      })
      const subkeys = deriveOaciSessionKeysOrtho(th, ssComb), nonce24 = rand136.slice(112, 136)
      const keyCommit = computeOaciBoxKeyCommit(subkeys.kCommit, hdr39, aadSha256)
      const ct = xchacha20Poly1305Seal(subkeys.kReq, nonce24, aadSha256, plaintext)
      zeroizeBytes(rand136)
      return { box: concatBytes(hdr39, writeU16Be(MULTI_KEM_SUITE_MLKEM1024_HQC256), writeU32Be(OACI_ORTHO_XMH_CT_BYTES), enc.capsule, ...(hasHw ? [ephP256!] : []), keyCommit, nonce24, ct), subkeys }
    }
    const rand88 = options.randBytes ? new Uint8Array(options.randBytes) : randomBytes(88)
    if (rand88.length !== 88) throw new RangeError("0x0201/0x0202 randBytes must be 88 bytes")
    const kemAlg: Oa3eKemAlgorithm = options.suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "x25519-ml-kem-1024" : "x25519-ml-kem-768"
    const rawEnc = pureTsKemEncapsRaw(kemAlg, options.recipientPublicKey, rand88.subarray(0, 64))
    try {
      const th = computeOaciTranscriptHash({
        headerBytes: hdr39, aad: aadBytes, recipientPublicKey: options.recipientPublicKey,
        hwPskPublicKey: hasHw ? options.hwPskPublicKey : undefined,
        ephemeralX25519Pub: rawEnc.capsule.subarray(0, 32), mlkemCiphertext: rawEnc.capsule.subarray(32), ephemeralP256Pub: ephP256
      })
      ssMaster = combineOaciMasterSecret({
        transcriptHash: th, mlkemSharedSecret: rawEnc.mlkemSharedSecret,
        x25519SharedSecret: rawEnc.x25519SharedSecret, hwPskSharedSecret: pskEff, requireHwPsk: pskEff !== undefined
      })
      const subkeys = deriveOaciSubkeys(ssMaster), nonce24 = rand88.slice(64, 88)
      const keyCommit = computeOaciBoxKeyCommit(subkeys.kCommit, hdr39, aadSha256)
      const ct = xchacha20Poly1305Seal(subkeys.kReq, nonce24, aadSha256, plaintext)
      return { box: concatBytes(hdr39, rawEnc.capsule, ...(hasHw ? [ephP256!] : []), keyCommit, nonce24, ct), subkeys }
    } finally {
      for (const b of [rand88, rawEnc.x25519SharedSecret, rawEnc.mlkemSharedSecret]) zeroizeBytes(b)
    }
  } finally {
    for (const b of [zHw, pskEff, ssMaster, ssComb]) zeroizeBytes(b)
  }
}

export const openOaciRequestBox = (
  box: Uint8Array,
  options: { readonly recipientSecretKeyRaw: Uint8Array; readonly aad: Uint8Array | string; readonly hwPskSecretKey32?: Uint8Array | undefined; readonly oobPsk32?: Uint8Array | undefined }
): { readonly plaintext: Uint8Array; readonly subkeys: OaciDerivedSubkeys } => {
  if (box.length < OA3E_HEADER_BYTES + 72) throw new Error("OACI request box truncated")
  for (let i = 0; i < 4; i++) if (box[i] !== OA3E_MAGIC[i]) throw new Error("Invalid OA3E magic in OACI request box")
  if (box[4] !== OA3E_VERSION) throw new Error("Invalid OA3E version in OACI request box")
  const suiteId = readU16Be(box, 5), flags = readU16Be(box, 35), nRcp = readU16Be(box, 37)
  if (nRcp !== 1 || (flags & ~OA3E_FLAGS_KNOWN_MASK) !== 0) throw new Error("Invalid OACI request box header")
  const hasHw = options.hwPskSecretKey32 !== undefined && options.hwPskSecretKey32.length > 0
  const hasOob = options.oobPsk32 !== undefined && options.oobPsk32.length > 0
  if (((flags & OA3E_FLAG_HW_PSK) !== 0) !== hasHw || ((flags & OA3E_FLAG_OOB_PSK) !== 0) !== hasOob) throw new Error("OACI request box PSK flag mismatch")
  const hdr39 = box.subarray(0, 39), aadBytes = normalizeOa3eAad(options.aad), aadSha256 = sha256Bytes(aadBytes)
  let zHw: Uint8Array | undefined, pskEff: Uint8Array | undefined, ssMaster: Uint8Array | undefined, ssComb: Uint8Array | undefined
  try {
    let pos: number, subkeys: OaciDerivedSubkeys
    if (suiteId === OA3E_SUITE_ORTHOGONAL_XCP) {
      if (readU16Be(box, 39) !== MULTI_KEM_SUITE_MLKEM1024_HQC256 || readU32Be(box, 41) !== OACI_ORTHO_XMH_CT_BYTES) throw new Error("Invalid 0x0301 box capsule")
      const capEnd = 45 + OACI_ORTHO_XMH_CT_BYTES; pos = capEnd
      let hwPk: Uint8Array | undefined, ephP256: Uint8Array | undefined
      if (hasHw) { ephP256 = box.subarray(pos, pos + OA3E_P256_PK_BYTES); pos += OA3E_P256_PK_BYTES; hwPk = p256PublicFromSecret(options.hwPskSecretKey32!); zHw = p256Ecdh(options.hwPskSecretKey32!, ephP256) }
      pskEff = resolveOaciEffectivePsk(hasHw, zHw, hasOob, options.oobPsk32)
      const dec = oaciOrthoXmhDecaps(options.recipientSecretKeyRaw, box.subarray(45, capEnd), pskEff)
      ssComb = dec.sharedSecret
      subkeys = deriveOaciSessionKeysOrtho(computeOaciTranscriptHash({ headerBytes: hdr39, aad: aadBytes, recipientPublicKey: dec.publicKey, hwPskPublicKey: hwPk, ephemeralX25519Pub: box.subarray(45, 77), mlkemCiphertext: box.subarray(77, capEnd), ephemeralP256Pub: ephP256 }), ssComb)
    } else if (suiteId === OA3E_SUITE_MLKEM768_XCHACHA20 || suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20) {
      const kemAlg: Oa3eKemAlgorithm = suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? "x25519-ml-kem-1024" : "x25519-ml-kem-768"
      const level: MlKemLevel = suiteId === OA3E_SUITE_MLKEM1024_XCHACHA20 ? 1024 : 768
      const capEnd = 39 + (level === 1024 ? 1600 : 1120); pos = capEnd
      if (!isValidOaciX25519PublicKey(box.subarray(39, 71))) throw new Error("Low-order X25519 ephemeral key")
      let hwPk: Uint8Array | undefined, ephP256: Uint8Array | undefined
      if (hasHw) { ephP256 = box.subarray(pos, pos + OA3E_P256_PK_BYTES); pos += OA3E_P256_PK_BYTES; hwPk = p256PublicFromSecret(options.hwPskSecretKey32!); zHw = p256Ecdh(options.hwPskSecretKey32!, ephP256) }
      pskEff = resolveOaciEffectivePsk(hasHw, zHw, hasOob, options.oobPsk32)
      const decoded = decodeRawOrProviderKemSk(kemAlg, undefined, options.recipientSecretKeyRaw)
      const xSs = x25519Ecdh(decoded.xSk, box.subarray(39, 71)), pqSs = mlkemDecapsInternal(level, decoded.pqDk, box.subarray(71, capEnd))
      try {
        ssMaster = combineOaciMasterSecret({ transcriptHash: computeOaciTranscriptHash({ headerBytes: hdr39, aad: aadBytes, recipientPublicKey: decoded.rxPub, hwPskPublicKey: hwPk, ephemeralX25519Pub: box.subarray(39, 71), mlkemCiphertext: box.subarray(71, capEnd), ephemeralP256Pub: ephP256 }), mlkemSharedSecret: pqSs, x25519SharedSecret: xSs, hwPskSharedSecret: pskEff, requireHwPsk: pskEff !== undefined })
        subkeys = deriveOaciSubkeys(ssMaster)
      } finally { zeroizeBytes(xSs); zeroizeBytes(pqSs) }
    } else { throw new Error(`Unsupported suite 0x${suiteId.toString(16)}`) }
    const tail = box.subarray(pos)
    if (tail.length < 72 || tail.length > 72 + OACI_MAX_BOX_PLAIN_BYTES || !constantTimeEqual(computeOaciBoxKeyCommit(subkeys.kCommit, hdr39, aadSha256), tail.subarray(0, 32))) {
      zeroizeOaciSubkeys(subkeys); throw new Error("OACI request box tail or key commitment invalid")
    }
    try { return { plaintext: xchacha20Poly1305Open(subkeys.kReq, tail.subarray(32, 56), aadSha256, tail.subarray(56)), subkeys } }
    catch (err) { zeroizeOaciSubkeys(subkeys); throw err }
  } finally { for (const b of [zHw, pskEff, ssMaster, ssComb]) zeroizeBytes(b) }
}

export const deriveOaciBlindReturnToken = (sessionSecret32: Uint8Array, epoch: bigint | number, turnIdx: bigint | number): Uint8Array => {
  if (sessionSecret32.length !== 32) throw new RangeError("sessionSecret32 must be 32 bytes")
  const ikm = concatBytes(sessionSecret32, writeU64Be(epoch), writeU64Be(turnIdx))
  try { return blake3DeriveKey("oa.oaci.blind.return_token.v1", ikm, 32) } finally { zeroizeBytes(ikm) }
}

export const deriveOaciBlindSurbSeed = (returnToken32: Uint8Array, surbIdx: number): Uint8Array => {
  if (returnToken32.length !== 32) throw new RangeError("returnToken32 must be 32 bytes")
  const ikm = concatBytes(returnToken32, writeU32Be(surbIdx >>> 0))
  try { return blake3DeriveKey("oa.oaci.blind.surb_seed.v1", ikm, 32) } finally { zeroizeBytes(ikm) }
}

export const buildOaciPacedResponseAad = (requestId: string | Uint8Array, chunkIndex: bigint | number, isFinal: boolean | number, cellType: OaciSphinxCellType): Uint8Array => {
  if (cellType !== OACI_CELL_TYPE_DATA && cellType !== OACI_CELL_TYPE_DECOY && cellType !== OACI_CELL_TYPE_RECEIPT) throw new RangeError(`Invalid cellType`)
  return concatBytes(buildOaciResponseChunkAad(requestId, chunkIndex, isFinal), new Uint8Array([cellType]))
}

export const sealOaciPacedResponseChunk = (input: {
  readonly kResp32: Uint8Array; readonly nRespPrefix16: Uint8Array; readonly requestId: string | Uint8Array
  readonly chunkIndex: bigint | number; readonly isFinal: boolean | number; readonly cellType: OaciSphinxCellType
  readonly bucket?: number | undefined; readonly plaintext: Uint8Array
}): Uint8Array => {
  if (input.kResp32.length !== 32) throw new RangeError("OACI K_resp must be 32 bytes")
  if (input.cellType === OACI_CELL_TYPE_DECOY && (input.plaintext.length !== 0 || Boolean(input.isFinal))) throw new Error("Invalid DECOY")
  if (input.cellType === OACI_CELL_TYPE_RECEIPT && (!input.isFinal || input.plaintext.length === 0)) throw new Error("Invalid RECEIPT")
  const padded = padOaciChunk(input.plaintext, input.bucket ?? OA3E_OACI_PAD_BUCKET_256)
  const nonce = buildOaciResponseChunkNonce(input.nRespPrefix16, input.chunkIndex)
  return concatBytes(nonce, xchacha20Poly1305Seal(input.kResp32, nonce, buildOaciPacedResponseAad(input.requestId, input.chunkIndex, input.isFinal, input.cellType), padded))
}

export const openOaciPacedResponseChunk = (input: {
  readonly kResp32: Uint8Array; readonly nRespPrefix16: Uint8Array; readonly requestId: string | Uint8Array
  readonly chunkIndex: bigint | number; readonly isFinal: boolean | number; readonly cellType: OaciSphinxCellType
  readonly bucket?: number | undefined; readonly frame: Uint8Array
}): Uint8Array => {
  if (input.kResp32.length !== 32) throw new RangeError("OACI K_resp must be 32 bytes")
  if (input.cellType === OACI_CELL_TYPE_DECOY && Boolean(input.isFinal)) throw new Error("DECOY cannot be isFinal=true")
  if (input.cellType === OACI_CELL_TYPE_RECEIPT && !input.isFinal) throw new Error("RECEIPT must be isFinal=true")
  if (input.frame.length < 24 + OA3E_AEAD_TAG_BYTES) throw new Error("OACI paced frame truncated")
  const expectedNonce = buildOaciResponseChunkNonce(input.nRespPrefix16, input.chunkIndex)
  if (!constantTimeEqual(input.frame.subarray(0, 24), expectedNonce)) throw new Error("OACI paced frame nonce mismatch")
  const unpadded = unpadOaciChunk(
    xchacha20Poly1305Open(input.kResp32, expectedNonce, buildOaciPacedResponseAad(input.requestId, input.chunkIndex, input.isFinal, input.cellType), input.frame.subarray(24)),
    input.bucket ?? OA3E_OACI_PAD_BUCKET_256
  )
  if (input.cellType === OACI_CELL_TYPE_DECOY && unpadded.length !== 0) throw new Error("DECOY unsealed to non-empty")
  if (input.cellType === OACI_CELL_TYPE_RECEIPT && unpadded.length === 0) throw new Error("RECEIPT unsealed to empty")
  return unpadded
}
