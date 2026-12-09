/**
 * OACI v1 Hardware-Bound PSK (`OA3E_FLAG_HW_PSK = 0x0004`), Transcript/Subkey
 * Derivation, Deterministic Bucket Padding, Response Chunk AEAD, and Coax
 * Bit-Exact HW-PSK Seal & Open (`RFC-002` §4.2, §5.3).
 *
 * Extracted from `e2ee-v3.ts` (#14593) to keep modules focused and strictly acyclic.
 */

import {
  OA3E_AEAD_TAG_BYTES,
  OA3E_FLAGS_KNOWN_MASK,
  OA3E_FLAG_HW_PSK,
  OA3E_FLAG_PQ_SENDER_SIG,
  OA3E_HEADER_BYTES,
  OA3E_KID_BYTES,
  OA3E_MAX_CHUNK_SIZE,
  OA3E_MIN_CHUNK_SIZE,
  OA3E_OACI_MAX_REQUEST_ID_BYTES,
  OA3E_OACI_NONCE_PREFIX_BYTES,
  OA3E_OACI_PAD_BUCKET_1024,
  OA3E_OACI_PAD_BUCKET_256,
  OA3E_OACI_PAD_BUCKET_256K,
  OA3E_OACI_PAD_BUCKET_MAX,
  OA3E_OACI_PAD_PREFIX_BYTES,
  OA3E_P256_SS_BYTES,
  OA3E_SUITE_MLKEM1024_XCHACHA20,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  OA3E_WRAPPED_DEK_BYTES,
  buildOa3eChunkAad,
  buildOa3eSignatureTranscript,
  computeOa3eCommitTag,
  computeOa3eHeaderHash,
  computeOa3eKeyId,
  deriveOa3eChunkKey,
  encodeOa3eHeader,
  getOa3eSuiteSpec,
  inspectOa3eHeader,
  isValidP256PublicKey,
  normalizeOa3eAad,
  openOa3eChunkAead,
  p256Ecdh,
  p256GenerateKeyPair,
  p256PublicFromSecret,
  requireOa3eProvider,
  sealOa3eChunkAead,
  type HybridKemKeyPair,
  type HybridKemRawEncapResult,
  type HybridSigKeyPair,
  type Oa3eCryptoProvider,
  type Oa3eKemAlgorithm,
  type OpenOa3eResult
} from "./e2ee-v3-core.ts"
import {
  blake3DeriveKey,
  blake3Hash,
  blake3Keyed,
  constantTimeEqual,
  randomBytes,
  readU16Be,
  readU32Be,
  sha3_256,
  writeU32Be,
  writeU64Be,
  xchacha20Poly1305Open,
  xchacha20Poly1305Seal,
  zeroizeBytes
} from "./e2ee-v3-primitives.ts"
import { x25519Ecdh, x25519PublicFromSecret } from "./pqc-curve25519.ts"
import { mlkemDecapsInternal, mlkemEncaps, mlkemEncapsInternal, type MlKemLevel } from "./pqc-ml-kem.ts"
import { concatBytes, utf8Encode } from "./sha256.ts"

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

  const aadBytes = normalizeOa3eAad(input.aad)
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

  const aadBytes = normalizeOa3eAad(options.aad)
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
    const headerHash = computeOa3eHeaderHash(headerBytes, recipientEntry)
    const commitTag = computeOa3eCommitTag(subkeys.kCommit, headerHash)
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
      const chunkKey = deriveOa3eChunkKey(subkeys.kReq, headerHash, chunkIndex, isFinal)
      const chunkAad = buildOa3eChunkAad(headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        const ctChunk = sealOa3eChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ptChunk)
        chunkParts.push(ctChunk)
        chunkTags.push(ctChunk.subarray(ctChunk.length - OA3E_AEAD_TAG_BYTES))
      } finally {
        zeroizeBytes(chunkKey)
      }
    }

    const parts: Array<Uint8Array> = [headerBytes, recipientEntry, commitTag, ...chunkParts]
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

  const aadBytes = normalizeOa3eAad(options.aad)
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
    const expectedCommit = computeOa3eCommitTag(subkeys.kCommit, header.headerHash)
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
        const provider = requireOa3eProvider(options.provider)
        const transcript = buildOa3eSignatureTranscript(header.headerHash, header.commitTag, chunkTags)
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
      const chunkKey = deriveOa3eChunkKey(subkeys.kReq, header.headerHash, chunkIndex, isFinal)
      const chunkAad = buildOa3eChunkAad(header.headerHash, chunkIndex, isFinal, callerAadHash)
      try {
        plainChunks.push(openOa3eChunkAead(suite.aead, chunkKey, chunkIndex, chunkAad, ctChunk))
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
