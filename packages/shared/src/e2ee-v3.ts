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
  OA3E_AEAD_TAG_BYTES,
  OA3E_COMMIT_TAG_BYTES,
  OA3E_DEFAULT_CHUNK_SIZE,
  OA3E_FLAGS_KNOWN_MASK,
  OA3E_FLAG_EPOCH_DERIVED_DEK,
  OA3E_FLAG_HW_PSK,
  OA3E_FLAG_PQ_SENDER_SIG,
  OA3E_HEADER_BYTES,
  OA3E_HW_PSK_RECIPIENT_1024_BYTES,
  OA3E_HW_PSK_RECIPIENT_768_BYTES,
  OA3E_KID_BYTES,
  OA3E_MAGIC,
  OA3E_MAX_CHUNK_SIZE,
  OA3E_MAX_RECIPIENTS,
  OA3E_MIN_CHUNK_SIZE,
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
  OA3E_SUITES,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_AES256GCM,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_VERSION,
  OA3E_WRAPPED_DEK_BYTES,
  buildOa3eChunkAad,
  buildOa3eSignatureTranscript,
  combineHybridKemSecrets,
  computeOa3eCommitTag,
  computeOa3eHeaderHash,
  computeOa3eKeyId,
  deriveConversationDek,
  deriveEpochObjectDek,
  deriveOa3eChunkKey,
  deriveStreamDek,
  encodeOa3eHeader,
  getDefaultOa3eCryptoProvider,
  getOa3eSuiteSpec,
  inspectOa3eHeader,
  isValidP256PublicKey,
  normalizeOa3eAad,
  openOa3eChunk,
  openOa3eChunkAead,
  p256Ecdh,
  p256GenerateKeyPair,
  p256PublicFromSecret,
  requireOa3eProvider,
  sealOa3eChunk,
  sealOa3eChunkAead,
  setDefaultOa3eCryptoProvider,
  type HybridKemEncapResult,
  type HybridKemKeyPair,
  type HybridKemRawDecapResult,
  type HybridKemRawEncapResult,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eAeadAlgorithm,
  type Oa3eCryptoProvider,
  type Oa3eKemAlgorithm,
  type Oa3eParsedHeader,
  type Oa3eRecipientWrap,
  type Oa3eSigAlgorithm,
  type Oa3eSuiteId,
  type Oa3eSuiteSpec,
  type OpenOa3eOptions,
  type OpenOa3eResult,
  type SealOa3eOptions
} from "./e2ee-v3-core.ts"
import {
  buildOaciResponseChunkAad,
  buildOaciResponseChunkNonce,
  combineOaciMasterSecret,
  computeOaciPaddedLength,
  computeOaciTranscriptHash,
  deriveOaciSubkeys,
  isValidOaciPadBucket,
  openOa3eHwPsk,
  openOaciResponseChunk,
  padOaciChunk,
  sealOa3eHwPsk,
  sealOaciResponseChunk,
  selectOaciBulkPadBucket,
  unpadOaciChunk,
  zeroizeOaciSubkeys,
  type OaciDerivedSubkeys,
  type OpenOa3eHwPskOptions,
  type OpenOa3eHwPskResult,
  type SealOa3eHwPskOptions,
  type SealOa3eHwPskResult
} from "./e2ee-v3-oaci.ts"
import {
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
import { concatBytes, utf8Encode } from "./sha256.ts"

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
      const provider = requireOa3eProvider(options.provider)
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
    const headerHash = computeOa3eHeaderHash(headerBytes, recipientsBytes)
    const commitTag = computeOa3eCommitTag(dek32, headerHash)
    const callerAadHash = blake3Hash(normalizeOa3eAad(options.aad), 32)

    const chunkParts: Array<Uint8Array> = []
    const chunkTags: Array<Uint8Array> = []
    const totalChunks = plaintext.length === 0 ? 1 : Math.ceil(plaintext.length / chunkSize)

    for (let k = 0; k < totalChunks; k++) {
      const start = k * chunkSize
      const end = Math.min(plaintext.length, start + chunkSize)
      const ptChunk = plaintext.subarray(start, end)
      const isFinal = k === totalChunks - 1 ? 1 : 0
      const chunkIndex = BigInt(k)
      const chunkKey = deriveOa3eChunkKey(dek32, headerHash, chunkIndex, isFinal)
      const chunkAad = buildOa3eChunkAad(headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        const ctChunk = sealOa3eChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ptChunk)
        chunkParts.push(ctChunk)
        chunkTags.push(ctChunk.subarray(ctChunk.length - OA3E_AEAD_TAG_BYTES))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    const parts: Array<Uint8Array> = [headerBytes, recipientsBytes, commitTag, ...chunkParts]

    if (hasSig) {
      const provider = requireOa3eProvider(options.provider)
      const sigKp = options.senderSigKeyPair!
      const senderKid = computeOa3eKeyId(sigKp.publicKey)
      const transcript = buildOa3eSignatureTranscript(headerHash, commitTag, chunkTags)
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
    const provider = requireOa3eProvider(options.provider)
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
    const expectedCommit = computeOa3eCommitTag(dek32, header.headerHash)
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
        const provider = requireOa3eProvider(options.provider)
        const transcript = buildOa3eSignatureTranscript(header.headerHash, header.commitTag, chunkTags)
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

    const callerAadHash = blake3Hash(normalizeOa3eAad(options.aad), 32)
    const plainChunks: Array<Uint8Array> = []
    for (let k = 0; k < chunkCount; k++) {
      const cStart = k * stride
      const cEnd = Math.min(streamBytes.length, cStart + stride)
      const ctChunk = streamBytes.subarray(cStart, cEnd)
      const isFinal = k === chunkCount - 1 ? 1 : 0
      const chunkIndex = BigInt(k)
      const chunkKey = deriveOa3eChunkKey(dek32, header.headerHash, chunkIndex, isFinal)
      const chunkAad = buildOa3eChunkAad(header.headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        plainChunks.push(openOa3eChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ctChunk))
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
  OA3E_AEAD_TAG_BYTES,
  OA3E_COMMIT_TAG_BYTES,
  OA3E_DEFAULT_CHUNK_SIZE,
  OA3E_FLAGS_KNOWN_MASK,
  OA3E_FLAG_EPOCH_DERIVED_DEK,
  OA3E_FLAG_HW_PSK,
  OA3E_FLAG_PQ_SENDER_SIG,
  OA3E_HEADER_BYTES,
  OA3E_HW_PSK_RECIPIENT_1024_BYTES,
  OA3E_HW_PSK_RECIPIENT_768_BYTES,
  OA3E_KID_BYTES,
  OA3E_MAGIC,
  OA3E_MAX_CHUNK_SIZE,
  OA3E_MAX_RECIPIENTS,
  OA3E_MIN_CHUNK_SIZE,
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
  OA3E_SUITES,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_AES256GCM,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_VERSION,
  OA3E_WRAPPED_DEK_BYTES,
  aes256GcmOpen,
  aes256GcmSeal,
  base64ToBytes,
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  buildOa3eChunkAad,
  buildOaciResponseChunkAad,
  buildOaciResponseChunkNonce,
  bytesToBase64,
  chacha20Poly1305Open,
  chacha20Poly1305Seal,
  combineHybridKemSecrets,
  combineOaciMasterSecret,
  computeOa3eCommitTag,
  computeOa3eHeaderHash,
  computeOa3eKeyId,
  computeOaciPaddedLength,
  computeOaciTranscriptHash,
  constantTimeEqual,
  deriveConversationDek,
  deriveEpochObjectDek,
  deriveOa3eChunkKey,
  deriveOaciSubkeys,
  deriveStreamDek,
  encodeOa3eHeader,
  getDefaultOa3eCryptoProvider,
  getOa3eSuiteSpec,
  hChaCha20,
  hkdfSha256,
  hmacSha256,
  inspectOa3eHeader,
  isValidOaciPadBucket,
  isValidP256PublicKey,
  openOa3eChunk,
  openOa3eHwPsk,
  openOaciResponseChunk,
  p256Ecdh,
  p256GenerateKeyPair,
  p256PublicFromSecret,
  padOaciChunk,
  randomBytes,
  sealOa3eChunk,
  sealOa3eHwPsk,
  sealOaciResponseChunk,
  selectOaciBulkPadBucket,
  setDefaultOa3eCryptoProvider,
  sha3_256,
  unpadOaciChunk,
  xchacha20Poly1305Open,
  xchacha20Poly1305Seal,
  zeroizeBytes,
  zeroizeOaciSubkeys,
  type HybridKemEncapResult,
  type HybridKemKeyPair,
  type HybridKemRawDecapResult,
  type HybridKemRawEncapResult,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eAeadAlgorithm,
  type Oa3eCryptoProvider,
  type Oa3eKemAlgorithm,
  type Oa3eParsedHeader,
  type Oa3eRecipientWrap,
  type Oa3eSigAlgorithm,
  type Oa3eSuiteId,
  type Oa3eSuiteSpec,
  type OaciDerivedSubkeys,
  type OpenOa3eHwPskOptions,
  type OpenOa3eHwPskResult,
  type OpenOa3eOptions,
  type OpenOa3eResult,
  type SealOa3eHwPskOptions,
  type SealOa3eHwPskResult,
  type SealOa3eOptions
}
