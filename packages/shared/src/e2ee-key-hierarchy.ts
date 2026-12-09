/**
 * 4-Level Hybrid Post-Quantum Multi-Device Key Hierarchy, Signed `EpochDirectory`
 * Chain Verification, `EpochHistoryBox`, Passkey PRF / SAS / QR / Recovery Kit
 * Onboarding (`docs/encryption/03-at-rest-encryption-and-synced-devices.md` §§3–5).
 *
 * Hierarchy:
 *   - Level 1 — Account Identity Key (`AIK`): Hybrid `Ed25519 + ML-DSA-65`
 *     (or `Ed25519 + ML-DSA-87` for CNSA 2.0) signing device approvals & `EpochDirectory`.
 *   - Level 2 — Per-Device Hardware Keypair (`DK`): `DK_kem` (`X25519 + ML-KEM-768/1024`)
 *     + `DK_sig` (`Ed25519 + ML-DSA-65/87`) with 6-digit SAS and signed QR pairing payload.
 *   - Level 3 — Epoch Account Sync Key (`ASK_epoch`, 256-bit) + `EpochHistoryBox`
 *     (`OA3E` under `ASK_{e+1}` wrapping prior `{ 1..e -> ASK_i }` for O(1) history read).
 *   - Level 4 — Per-Conversation DEK (`deriveConversationDek`) & per-turn stream key
 *     (`deriveTurnStreamKey`).
 *
 * Strictly isomorphic (zero `node:*` imports, zero Node `Buffer`) so browser,
 * WKWebView, Convex, and Node share one canonical implementation via `Oa3eCryptoProvider`.
 */

import { Option, Schema } from "effect"
import {
  DeviceApprovalQrPayloadJsonSchema,
  EpochDirectoryPayloadJsonSchema,
  EpochHistoryBoxPayloadJsonSchema,
  PrevEpochDirectoryRevokedJsonSchema,
  WrappedAccountSlotPayloadJsonSchema
} from "./e2ee-key-hierarchy-schemas.ts"
import {
  base64ToBytes,
  bytesToBase64,
  constantTimeEqual,
  deriveConversationDek,
  deriveStreamDek,
  getDefaultOa3eCryptoProvider,
  getOa3eSuiteSpec,
  hkdfSha256,
  OA3E_SUITE_MLKEM768_XCHACHA20,
  openOa3e,
  randomBytes,
  sealOa3e,
  zeroizeBytes,
  type HybridKemKeyPair,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eCryptoProvider,
  type Oa3eSigAlgorithm,
  type Oa3eSuiteId
} from "./e2ee-v3.ts"
import { bytesToHex, concatBytes, sha256Bytes, sha256Hex, utf8Encode } from "./sha256.ts"
import { deriveRoomId, type PqMlsHashRootAlg } from "./pq-mls-team.ts"

export { deriveConversationDek }

/** `TURN_STREAM_KEY(turnId) = HKDF-SHA256(CDEK, "", "oa.stream.v3:" || turnId)` */
export const deriveTurnStreamKey = (cdek32: Uint8Array, turnId: string): Uint8Array =>
  deriveStreamDek(cdek32, turnId)

const UTF8_DECODER = new TextDecoder()

const requireProvider = (provider?: Oa3eCryptoProvider): Oa3eCryptoProvider => {
  const resolved = provider ?? getDefaultOa3eCryptoProvider()
  if (!resolved) {
    throw new Error(
      "E2EE key hierarchy operation requires an Oa3eCryptoProvider. " +
        "Pass `{ provider }` or call `setDefaultOa3eCryptoProvider(...)`."
    )
  }
  return resolved
}

// ---------------------------------------------------------------------------
// Hybrid Signature Wire Encoding (`v1.<alg>.<ed25519B64>.<mldsaB64>`)
// ---------------------------------------------------------------------------

export const encodeHybridSignature = (
  algorithm: Oa3eSigAlgorithm,
  signature: HybridSignature
): string =>
  `v1.${algorithm}.${bytesToBase64(signature.ed25519Sig)}.${bytesToBase64(signature.mldsaSig)}`

export const decodeHybridSignature = (
  encoded: string
): { readonly algorithm: Oa3eSigAlgorithm; readonly signature: HybridSignature } => {
  const parts = encoded.trim().split(".")
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Malformed hybrid signature encoding")
  }
  const alg = parts[1]
  if (alg !== "ed25519-ml-dsa-65" && alg !== "ed25519-ml-dsa-87") {
    throw new Error(`Unsupported hybrid signature algorithm: ${alg ?? ""}`)
  }
  const ed25519Sig = base64ToBytes(parts[2]!)
  const mldsaSig = base64ToBytes(parts[3]!)
  return {
    algorithm: alg,
    signature: { ed25519Sig, mldsaSig }
  }
}

const buildDomainMessage = (domain: string, payload: Uint8Array): Uint8Array =>
  concatBytes(utf8Encode(`oa.e2ee.sig.v1:${domain}\0`), payload)

export const signHybridDomain = (
  signerKeyPair: HybridSigKeyPair,
  domain: string,
  payload: Uint8Array,
  provider?: Oa3eCryptoProvider
): string => {
  const p = requireProvider(provider)
  const msg = buildDomainMessage(domain, payload)
  const sig = p.signHybrid(signerKeyPair.algorithm, signerKeyPair.secretKey, msg)
  return encodeHybridSignature(signerKeyPair.algorithm, sig)
}

export const verifyHybridDomain = (
  publicKey: Uint8Array,
  domain: string,
  payload: Uint8Array,
  encodedSignature: string,
  expectedAlgorithm?: Oa3eSigAlgorithm,
  provider?: Oa3eCryptoProvider
): boolean => {
  try {
    const p = requireProvider(provider)
    const decoded = decodeHybridSignature(encodedSignature)
    if (expectedAlgorithm !== undefined && decoded.algorithm !== expectedAlgorithm) {
      return false
    }
    const msg = buildDomainMessage(domain, payload)
    return p.verifyHybrid(decoded.algorithm, publicKey, msg, decoded.signature)
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Level 1: Account Identity Keypair (AIK)
// ---------------------------------------------------------------------------

export type AccountIdentityKeyPair = HybridSigKeyPair

export const generateAccountIdentityKeyPair = (options?: {
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}): AccountIdentityKeyPair => {
  const suite = getOa3eSuiteSpec(options?.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20)
  const provider = requireProvider(options?.provider)
  return provider.generateSigKeyPair(suite.sig)
}

// ---------------------------------------------------------------------------
// Level 2: Per-Device Hardware Keypair (DK), SAS Code & QR Pairing Payload
// ---------------------------------------------------------------------------

export interface DeviceKeyPair {
  readonly deviceId: string
  readonly suiteId: Oa3eSuiteId
  readonly kem: HybridKemKeyPair
  readonly sig: HybridSigKeyPair
}

export interface EpochDirectoryDeviceEntry {
  readonly deviceId: string
  readonly suiteId: Oa3eSuiteId
  readonly kemPublicKeyB64: string
  readonly sigPublicKeyB64: string
  readonly kemPubHash: string
  readonly sigPubHash: string
}

export const generateDeviceKeyPair = (
  deviceId: string,
  options?: {
    readonly suiteId?: Oa3eSuiteId | undefined
    readonly provider?: Oa3eCryptoProvider | undefined
  }
): DeviceKeyPair => {
  const cleanId = deviceId.trim()
  if (cleanId.length === 0) {
    throw new Error("deviceId must be non-empty")
  }
  const suiteId = options?.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  const suite = getOa3eSuiteSpec(suiteId)
  const provider = requireProvider(options?.provider)
  return {
    deviceId: cleanId,
    suiteId,
    kem: provider.generateKemKeyPair(suite.kem),
    sig: provider.generateSigKeyPair(suite.sig)
  }
}

export const toEpochDirectoryDeviceEntry = (
  input:
    | DeviceKeyPair
    | {
        readonly deviceId: string
        readonly suiteId?: Oa3eSuiteId | undefined
        readonly kemPublicKey: Uint8Array
        readonly sigPublicKey: Uint8Array
      }
): EpochDirectoryDeviceEntry => {
  const kemPub = "kem" in input ? input.kem.publicKey : input.kemPublicKey
  const sigPub = "sig" in input ? input.sig.publicKey : input.sigPublicKey
  const suiteId = input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  return {
    deviceId: input.deviceId.trim(),
    suiteId,
    kemPublicKeyB64: bytesToBase64(kemPub),
    sigPublicKeyB64: bytesToBase64(sigPub),
    kemPubHash: sha256Hex(kemPub),
    sigPubHash: sha256Hex(sigPub)
  }
}

/**
 * Deterministic 6-digit Short Authentication String (SAS) formatted as `"XXX-XXX"`,
 * binding the device's hybrid KEM public key, hybrid signing public key, and accountId.
 */
export const computeDeviceSasCode = (
  kemPub: Uint8Array,
  sigPub: Uint8Array,
  accountId: string
): string => {
  const cleanAccount = accountId.trim()
  if (cleanAccount.length === 0) {
    throw new Error("accountId must be non-empty for SAS computation")
  }
  const digest = sha256Bytes(
    utf8Encode("oa.e2ee.sas.v1\0"),
    utf8Encode(cleanAccount),
    new Uint8Array([0]),
    kemPub,
    new Uint8Array([0]),
    sigPub
  )
  const raw =
    (((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0) % 1_000_000
  const padded = raw.toString(10).padStart(6, "0")
  return `${padded.slice(0, 3)}-${padded.slice(3, 6)}`
}

export interface HashRootPairingAnchor {
  readonly hashSigAlg: PqMlsHashRootAlg // 0x01 = SLH-DSA, 0x02 = SHRINCS
  readonly hashRootPkB64: string
  readonly roomIdHex: string // BLAKE3("oa.room.id.v1" || u8(hashSigAlg) || hashRootPk)
  readonly anchorSigB64?: string | undefined
}

export interface DeviceApprovalQrPayload {
  readonly v: 1
  readonly accountId: string
  readonly deviceId: string
  readonly name: string
  readonly platform: string
  readonly suiteId: Oa3eSuiteId
  readonly kemPublicKeyB64: string
  readonly sigPublicKeyB64: string
  readonly kemPubHash: string
  readonly sigPubHash: string
  readonly sasCode: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
  readonly hashRootAnchor?: HashRootPairingAnchor | undefined
  readonly selfSig: string
}

const QR_PREFIX = "oa-pair-v1:"

const qrSignBodyBytes = (body: Omit<DeviceApprovalQrPayload, "selfSig">): Uint8Array =>
  utf8Encode(
    JSON.stringify({
      v: body.v,
      accountId: body.accountId,
      deviceId: body.deviceId,
      name: body.name,
      platform: body.platform,
      suiteId: body.suiteId,
      kemPublicKeyB64: body.kemPublicKeyB64,
      sigPublicKeyB64: body.sigPublicKeyB64,
      kemPubHash: body.kemPubHash,
      sigPubHash: body.sigPubHash,
      sasCode: body.sasCode,
      issuedAtMs: body.issuedAtMs,
      expiresAtMs: body.expiresAtMs,
      ...(body.hashRootAnchor !== undefined ? { hashRootAnchor: body.hashRootAnchor } : {})
    })
  )

export const encodeDeviceApprovalQrPayload = (input: {
  readonly accountId: string
  readonly deviceKeyPair: DeviceKeyPair
  readonly name: string
  readonly platform: string
  readonly nowMs?: number | undefined
  readonly ttlMs?: number | undefined
  readonly hashRootAnchor?:
    | {
        readonly hashSigAlg: PqMlsHashRootAlg
        readonly hashRootPk: Uint8Array
        readonly anchorSig?: Uint8Array | undefined
      }
    | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}): { readonly qrString: string; readonly payload: DeviceApprovalQrPayload } => {
  const issuedAtMs = input.nowMs ?? Date.now()
  const ttlMs = input.ttlMs ?? 10 * 60 * 1000
  const expiresAtMs = issuedAtMs + ttlMs
  const kemPub = input.deviceKeyPair.kem.publicKey
  const sigPub = input.deviceKeyPair.sig.publicKey
  const sasCode = computeDeviceSasCode(kemPub, sigPub, input.accountId)
  const hashRootAnchor: HashRootPairingAnchor | undefined = input.hashRootAnchor
    ? {
        hashSigAlg: input.hashRootAnchor.hashSigAlg,
        hashRootPkB64: bytesToBase64(input.hashRootAnchor.hashRootPk),
        roomIdHex: bytesToHex(
          deriveRoomId(input.hashRootAnchor.hashSigAlg, input.hashRootAnchor.hashRootPk)
        ),
        ...(input.hashRootAnchor.anchorSig !== undefined
          ? { anchorSigB64: bytesToBase64(input.hashRootAnchor.anchorSig) }
          : {})
      }
    : undefined
  const body: Omit<DeviceApprovalQrPayload, "selfSig"> = {
    v: 1,
    accountId: input.accountId.trim(),
    deviceId: input.deviceKeyPair.deviceId,
    name: input.name.trim(),
    platform: input.platform.trim(),
    suiteId: input.deviceKeyPair.suiteId,
    kemPublicKeyB64: bytesToBase64(kemPub),
    sigPublicKeyB64: bytesToBase64(sigPub),
    kemPubHash: sha256Hex(kemPub),
    sigPubHash: sha256Hex(sigPub),
    sasCode,
    issuedAtMs,
    expiresAtMs,
    ...(hashRootAnchor !== undefined ? { hashRootAnchor } : {})
  }
  const selfSig = signHybridDomain(
    input.deviceKeyPair.sig,
    "device-qr-pair",
    qrSignBodyBytes(body),
    input.provider
  )
  const payload: DeviceApprovalQrPayload = { ...body, selfSig }
  const qrString = `${QR_PREFIX}${bytesToBase64(utf8Encode(JSON.stringify(payload)))}`
  return { qrString, payload }
}

export const verifyDeviceApprovalQrPayload = (
  qrString: string,
  options: {
    readonly expectedAccountId: string
    readonly expectedSasCode?: string | undefined
    readonly expectedRoomIdHex?: string | undefined
    readonly requireHashRootAnchor?: boolean | undefined
    readonly verifyHashRootSignature?:
      | ((input: {
          readonly hashSigAlg: PqMlsHashRootAlg
          readonly hashRootPk: Uint8Array
          readonly roomIdHex: string
          readonly anchorSig: Uint8Array
          readonly bodyBytes: Uint8Array
        }) => boolean)
      | undefined
    readonly nowMs?: number | undefined
    readonly provider?: Oa3eCryptoProvider | undefined
  }
): DeviceApprovalQrPayload => {
  if (!qrString.startsWith(QR_PREFIX)) {
    throw new Error("Invalid pairing QR payload prefix")
  }
  const json = UTF8_DECODER.decode(base64ToBytes(qrString.slice(QR_PREFIX.length)))
  const decodedOpt = Schema.decodeUnknownOption(DeviceApprovalQrPayloadJsonSchema)(json)
  if (Option.isNone(decodedOpt)) {
    throw new Error("Malformed pairing QR payload fields")
  }
  const parsed = decodedOpt.value as DeviceApprovalQrPayload
  if (parsed.accountId !== options.expectedAccountId.trim()) {
    throw new Error("Pairing QR payload accountId mismatch")
  }
  const nowMs = options.nowMs ?? Date.now()
  if (nowMs > parsed.expiresAtMs) {
    throw new Error("Pairing QR payload has expired")
  }

  const suite = getOa3eSuiteSpec(parsed.suiteId)
  const kemPub = base64ToBytes(parsed.kemPublicKeyB64)
  const sigPub = base64ToBytes(parsed.sigPublicKeyB64)
  if (kemPub.length !== suite.kemPublicKeyBytes) {
    throw new Error("Pairing QR KEM public key length does not match suite")
  }
  if (sha256Hex(kemPub) !== parsed.kemPubHash || sha256Hex(sigPub) !== parsed.sigPubHash) {
    throw new Error("Pairing QR public key hash mismatch")
  }

  const recomputedSas = computeDeviceSasCode(kemPub, sigPub, parsed.accountId)
  if (recomputedSas !== parsed.sasCode) {
    throw new Error("Pairing QR SAS code mismatch")
  }
  if (options.expectedSasCode !== undefined && options.expectedSasCode.trim() !== recomputedSas) {
    throw new Error(
      `Pairing SAS code verification failed: expected ${options.expectedSasCode}, got ${recomputedSas}`
    )
  }

  if (options.requireHashRootAnchor && parsed.hashRootAnchor === undefined) {
    throw new Error("Pairing QR payload missing required RFC-003 hash-based root anchor")
  }

  const body: Omit<DeviceApprovalQrPayload, "selfSig"> = {
    v: 1,
    accountId: parsed.accountId,
    deviceId: parsed.deviceId,
    name: parsed.name,
    platform: parsed.platform,
    suiteId: suite.suiteId,
    kemPublicKeyB64: parsed.kemPublicKeyB64,
    sigPublicKeyB64: parsed.sigPublicKeyB64,
    kemPubHash: parsed.kemPubHash,
    sigPubHash: parsed.sigPubHash,
    sasCode: parsed.sasCode,
    issuedAtMs: parsed.issuedAtMs,
    expiresAtMs: parsed.expiresAtMs,
    ...(parsed.hashRootAnchor !== undefined ? { hashRootAnchor: parsed.hashRootAnchor } : {})
  }
  const bodyBytes = qrSignBodyBytes(body)

  if (parsed.hashRootAnchor !== undefined) {
    const anchorPk = base64ToBytes(parsed.hashRootAnchor.hashRootPkB64)
    const derivedRoomIdHex = bytesToHex(deriveRoomId(parsed.hashRootAnchor.hashSigAlg, anchorPk))
    if (derivedRoomIdHex !== parsed.hashRootAnchor.roomIdHex.toLowerCase()) {
      throw new Error("Pairing QR hash root anchor roomIdHex mismatch")
    }
    if (
      options.expectedRoomIdHex !== undefined &&
      options.expectedRoomIdHex.toLowerCase() !== derivedRoomIdHex
    ) {
      throw new Error(
        `Pairing QR hash root anchor roomId mismatch: expected ${options.expectedRoomIdHex}, got ${derivedRoomIdHex}`
      )
    }
    if (options.verifyHashRootSignature !== undefined) {
      if (!parsed.hashRootAnchor.anchorSigB64) {
        throw new Error("Pairing QR hash root anchor missing anchorSigB64")
      }
      const anchorSig = base64ToBytes(parsed.hashRootAnchor.anchorSigB64)
      const ok = options.verifyHashRootSignature({
        hashSigAlg: parsed.hashRootAnchor.hashSigAlg,
        hashRootPk: anchorPk,
        roomIdHex: derivedRoomIdHex,
        anchorSig,
        bodyBytes
      })
      if (!ok) {
        throw new Error("Pairing QR hash-based root anchor signature verification failed")
      }
    }
  }

  const sigValid = verifyHybridDomain(
    sigPub,
    "device-qr-pair",
    bodyBytes,
    parsed.selfSig,
    suite.sig,
    options.provider
  )
  if (!sigValid) {
    throw new Error("Pairing QR hybrid self-signature verification failed")
  }
  return { ...body, selfSig: parsed.selfSig }
}

export interface DeviceApprovalStatement {
  readonly accountId: string
  readonly deviceId: string
  readonly kemPublicKeyB64: string
  readonly sigPublicKeyB64: string
  readonly approvedByDeviceId: string
  readonly epoch: number
}

const deviceApprovalBytes = (s: DeviceApprovalStatement): Uint8Array =>
  utf8Encode(
    JSON.stringify({
      v: 1,
      accountId: s.accountId,
      deviceId: s.deviceId,
      kemPubHash: sha256Hex(base64ToBytes(s.kemPublicKeyB64)),
      sigPubHash: sha256Hex(base64ToBytes(s.sigPublicKeyB64)),
      approvedByDeviceId: s.approvedByDeviceId,
      epoch: s.epoch
    })
  )

export const signDeviceApproval = (
  statement: DeviceApprovalStatement,
  signerKeyPair: HybridSigKeyPair,
  provider?: Oa3eCryptoProvider
): string => signHybridDomain(signerKeyPair, "device-approval", deviceApprovalBytes(statement), provider)

export const verifyDeviceApproval = (
  statement: DeviceApprovalStatement,
  signerPublicKey: Uint8Array,
  approvalSig: string,
  expectedAlgorithm?: Oa3eSigAlgorithm,
  provider?: Oa3eCryptoProvider
): boolean =>
  verifyHybridDomain(
    signerPublicKey,
    "device-approval",
    deviceApprovalBytes(statement),
    approvalSig,
    expectedAlgorithm,
    provider
  )

// ---------------------------------------------------------------------------
// Level 3: Epoch Account Sync Key (ASK_epoch), EpochDirectory Chain & HistoryBox
// ---------------------------------------------------------------------------

export interface EpochDirectoryPayload {
  readonly v: 1
  readonly accountId: string
  readonly epoch: number
  readonly minWriteEpoch: number
  readonly suiteId: Oa3eSuiteId
  readonly prevEpochHash: string
  readonly aikPublicKeyB64: string
  readonly devices: ReadonlyArray<EpochDirectoryDeviceEntry>
  readonly revokedDeviceIds: ReadonlyArray<string>
}

export interface SignedEpochDirectoryRecord {
  readonly accountId: string
  readonly epoch: number
  readonly minWriteEpoch: number
  readonly prevEpochHash: string
  readonly epochDirectoryJson: string
  readonly directorySig: string
  readonly epochHash: string
  readonly epochHistoryBoxEnc?: string | undefined
}

export interface WrappedKeyBundleRecord {
  readonly targetId: string
  readonly targetKind: "device" | "passkey_prf" | "recovery_kit"
  readonly wrappedKeyEnvelopeB64: string
}

export interface PasskeyPrfSlotConfig {
  readonly credentialId: string
  readonly prfOutput32: Uint8Array
}

export interface RecoveryKitSlotConfig {
  readonly targetId?: string | undefined
  readonly recoveryKey: Uint8Array | string
}

const canonicalSortDevices = (
  devices: ReadonlyArray<EpochDirectoryDeviceEntry>
): ReadonlyArray<EpochDirectoryDeviceEntry> => {
  const seen = new Set<string>()
  const normalized: Array<EpochDirectoryDeviceEntry> = []
  for (const d of devices) {
    const id = d.deviceId.trim()
    if (id.length === 0) throw new Error("EpochDirectory deviceId must be non-empty")
    if (seen.has(id)) throw new Error(`Duplicate deviceId in EpochDirectory: ${id}`)
    seen.add(id)
    normalized.push({
      deviceId: id,
      suiteId: d.suiteId,
      kemPublicKeyB64: d.kemPublicKeyB64,
      sigPublicKeyB64: d.sigPublicKeyB64,
      kemPubHash: d.kemPubHash,
      sigPubHash: d.sigPubHash
    })
  }
  normalized.sort((a, b) => (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0))
  return normalized
}

const canonicalSortStrings = (items: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(items.map((s) => s.trim()).filter((s) => s.length > 0))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  )

const epochSigInputBytes = (fields: {
  readonly accountId: string
  readonly epoch: number
  readonly minWriteEpoch: number
  readonly prevEpochHash: string
  readonly epochDirectoryJson: string
}): Uint8Array =>
  utf8Encode(
    `${fields.accountId}\0${fields.epoch}\0${fields.minWriteEpoch}\0${fields.prevEpochHash}\0${fields.epochDirectoryJson}`
  )

export const computeEpochHash = (fields: {
  readonly accountId: string
  readonly epoch: number
  readonly minWriteEpoch: number
  readonly prevEpochHash: string
  readonly epochDirectoryJson: string
  readonly directorySig: string
}): string =>
  sha256Hex(
    utf8Encode(
      `oa.e2ee.epoch.v1\0${fields.accountId}\0${fields.epoch}\0${fields.minWriteEpoch}\0${fields.prevEpochHash}\0${fields.epochDirectoryJson}\0${fields.directorySig}`
    )
  )

const deviceAskAad = (accountId: string, epoch: number, deviceId: string): string =>
  `oa.e2ee.ask.v1:${accountId}:e${epoch}:dev:${deviceId}`

const historyBoxAad = (accountId: string, epoch: number): string =>
  `oa.e2ee.history_box.v1:${accountId}:e${epoch}`

export const wrapDeviceEpochKey = (input: {
  readonly accountId: string
  readonly epoch: number
  readonly deviceId: string
  readonly deviceKemPublicKey: Uint8Array
  readonly ask32: Uint8Array
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}): string => {
  if (input.ask32.length !== 32) {
    throw new RangeError(`ASK must be 32 bytes (got ${input.ask32.length})`)
  }
  const suiteId = input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  const envelope = sealOa3e(input.ask32, {
    suiteId,
    epochId: input.epoch,
    recipientPublicKeys: [input.deviceKemPublicKey],
    aad: deviceAskAad(input.accountId, input.epoch, input.deviceId),
    provider: input.provider
  })
  return bytesToBase64(envelope)
}

export const unwrapDeviceEpochKey = (
  wrappedKeyEnvelopeB64: string,
  dkKemKeyPair: HybridKemKeyPair,
  expectedEpoch: number,
  options: {
    readonly accountId: string
    readonly deviceId: string
    readonly provider?: Oa3eCryptoProvider | undefined
  }
): Uint8Array => {
  const opened = openOa3e(base64ToBytes(wrappedKeyEnvelopeB64), {
    recipientKeyPair: dkKemKeyPair,
    aad: deviceAskAad(options.accountId, expectedEpoch, options.deviceId),
    provider: options.provider
  })
  if (opened.header.epochId !== BigInt(expectedEpoch)) {
    zeroizeBytes(opened.plaintext)
    throw new Error(
      `Device epoch key envelope epoch mismatch: expected ${expectedEpoch}, got ${opened.header.epochId}`
    )
  }
  if (opened.plaintext.length !== 32) {
    zeroizeBytes(opened.plaintext)
    throw new Error(`Unwrapped ASK must be 32 bytes (got ${opened.plaintext.length})`)
  }
  return opened.plaintext
}

interface EpochHistoryBoxPayload {
  readonly v: 1
  readonly accountId: string
  readonly maxPriorEpoch: number
  readonly keys: Readonly<Record<string, string>>
}

export const sealEpochHistoryBox = (input: {
  readonly accountId: string
  readonly targetEpoch: number
  readonly askCurrent32: Uint8Array
  readonly priorEpochKeys: ReadonlyMap<number, Uint8Array> | Readonly<Record<number, Uint8Array>>
  readonly suiteId?: Oa3eSuiteId | undefined
}): string => {
  if (input.askCurrent32.length !== 32) {
    throw new RangeError(`ASK_current must be 32 bytes (got ${input.askCurrent32.length})`)
  }
  const entries: Array<[number, Uint8Array]> =
    input.priorEpochKeys instanceof Map
      ? [...input.priorEpochKeys.entries()]
      : Object.entries(input.priorEpochKeys).map(([k, v]) => [Number(k), v])

  const keysObj: Record<string, string> = {}
  let maxPriorEpoch = 0
  entries.sort((a, b) => a[0] - b[0])
  for (const [ep, keyBytes] of entries) {
    if (!Number.isInteger(ep) || ep < 1 || ep >= input.targetEpoch) {
      throw new RangeError(`Invalid prior epoch ${ep} for EpochHistoryBox(${input.targetEpoch})`)
    }
    if (keyBytes.length !== 32) {
      throw new RangeError(`Prior epoch ${ep} ASK must be 32 bytes`)
    }
    keysObj[String(ep)] = bytesToBase64(keyBytes)
    if (ep > maxPriorEpoch) maxPriorEpoch = ep
  }

  const payload: EpochHistoryBoxPayload = {
    v: 1,
    accountId: input.accountId,
    maxPriorEpoch,
    keys: keysObj
  }
  const sealed = sealOa3e(utf8Encode(JSON.stringify(payload)), {
    suiteId: input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20,
    epochId: input.targetEpoch,
    epochBaseKey: input.askCurrent32,
    aad: historyBoxAad(input.accountId, input.targetEpoch)
  })
  return bytesToBase64(sealed)
}

export const openEpochHistoryBox = (
  epochHistoryBoxEncB64: string,
  askCurrent32: Uint8Array,
  options: {
    readonly accountId: string
    readonly expectedEpoch: number
  }
): Map<number, Uint8Array> => {
  const opened = openOa3e(base64ToBytes(epochHistoryBoxEncB64), {
    epochBaseKey: askCurrent32,
    aad: historyBoxAad(options.accountId, options.expectedEpoch)
  })
  if (opened.header.epochId !== BigInt(options.expectedEpoch)) {
    zeroizeBytes(opened.plaintext)
    throw new Error(
      `EpochHistoryBox epoch mismatch: expected ${options.expectedEpoch}, got ${opened.header.epochId}`
    )
  }
  const decodedOpt = Schema.decodeUnknownOption(EpochHistoryBoxPayloadJsonSchema)(
    UTF8_DECODER.decode(opened.plaintext)
  )
  zeroizeBytes(opened.plaintext)
  if (Option.isNone(decodedOpt) || decodedOpt.value.accountId !== options.accountId) {
    throw new Error("Malformed EpochHistoryBox payload")
  }
  const parsed = decodedOpt.value
  const out = new Map<number, Uint8Array>()
  for (const [k, b64] of Object.entries(parsed.keys)) {
    const ep = Number(k)
    if (!Number.isInteger(ep) || ep < 1 || ep >= options.expectedEpoch) {
      throw new Error(`Invalid epoch key ${k} inside EpochHistoryBox`)
    }
    const bytes = base64ToBytes(b64)
    if (bytes.length !== 32) {
      throw new Error(`Invalid ASK length for epoch ${ep} inside EpochHistoryBox`)
    }
    out.set(ep, bytes)
  }
  return out
}

// ---------------------------------------------------------------------------
// Zero-Peer Recovery & Onboarding Slots (Passkey PRF & 256-bit Recovery Kit)
// ---------------------------------------------------------------------------

interface WrappedAccountSlotPayload {
  readonly v: 1
  readonly accountId: string
  readonly epoch: number
  readonly askB64: string
  readonly aikAlgorithm: Oa3eSigAlgorithm
  readonly aikPublicKeyB64: string
  readonly aikSecretKeyB64: string
}

export interface UnwrappedAccountKeySlot {
  readonly accountId: string
  readonly epoch: number
  readonly ask32: Uint8Array
  readonly aikKeyPair: AccountIdentityKeyPair
}

export const derivePasskeyPrfKek = (prfOutput32: Uint8Array, accountId: string): Uint8Array => {
  if (prfOutput32.length < 32) {
    throw new RangeError(`Passkey PRF output must be at least 32 bytes (got ${prfOutput32.length})`)
  }
  const cleanAccount = accountId.trim()
  if (cleanAccount.length === 0) {
    throw new Error("accountId must be non-empty for Passkey PRF KEK derivation")
  }
  return hkdfSha256(
    prfOutput32,
    new Uint8Array(0),
    utf8Encode(`oa.e2ee.prf.v1:${cleanAccount}`),
    32
  )
}

const prfSlotAad = (accountId: string, epoch: number): string =>
  `oa.e2ee.prf.slot.v1:${accountId}:e${epoch}`

export const wrapAccountKeysForPasskeyPrf = (input: {
  readonly prfOutput32: Uint8Array
  readonly accountId: string
  readonly epoch: number
  readonly ask32: Uint8Array
  readonly aikKeyPair: AccountIdentityKeyPair
  readonly suiteId?: Oa3eSuiteId | undefined
}): string => {
  if (input.ask32.length !== 32) {
    throw new RangeError(`ASK must be 32 bytes (got ${input.ask32.length})`)
  }
  const kek = derivePasskeyPrfKek(input.prfOutput32, input.accountId)
  try {
    const payload: WrappedAccountSlotPayload = {
      v: 1,
      accountId: input.accountId.trim(),
      epoch: input.epoch,
      askB64: bytesToBase64(input.ask32),
      aikAlgorithm: input.aikKeyPair.algorithm,
      aikPublicKeyB64: bytesToBase64(input.aikKeyPair.publicKey),
      aikSecretKeyB64: bytesToBase64(input.aikKeyPair.secretKey)
    }
    const sealed = sealOa3e(utf8Encode(JSON.stringify(payload)), {
      suiteId: input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: input.epoch,
      epochBaseKey: kek,
      aad: prfSlotAad(input.accountId.trim(), input.epoch)
    })
    return bytesToBase64(sealed)
  } finally {
    zeroizeBytes(kek)
  }
}

export const unwrapAccountKeysFromPasskeyPrf = (input: {
  readonly envelopeB64: string
  readonly prfOutput32: Uint8Array
  readonly accountId: string
  readonly expectedEpoch?: number | undefined
}): UnwrappedAccountKeySlot => {
  const cleanAccount = input.accountId.trim()
  const kek = derivePasskeyPrfKek(input.prfOutput32, cleanAccount)
  try {
    const raw = base64ToBytes(input.envelopeB64)
    const epochHint = input.expectedEpoch
    // If expectedEpoch is not given, read epochId from header bytes (offset 7..15) after open validates AAD
    const headerEpoch =
      epochHint !== undefined
        ? epochHint
        : Number(new DataView(raw.buffer, raw.byteOffset + 7, 8).getBigUint64(0, false))
    const opened = openOa3e(raw, {
      epochBaseKey: kek,
      aad: prfSlotAad(cleanAccount, headerEpoch)
    })
    const decodedOpt = Schema.decodeUnknownOption(WrappedAccountSlotPayloadJsonSchema)(
      UTF8_DECODER.decode(opened.plaintext)
    )
    zeroizeBytes(opened.plaintext)
    if (Option.isNone(decodedOpt) || decodedOpt.value.accountId !== cleanAccount) {
      throw new Error("Malformed Passkey PRF key slot payload")
    }
    const parsed = decodedOpt.value
    if (epochHint !== undefined && parsed.epoch !== epochHint) {
      throw new Error(`Passkey PRF slot epoch mismatch: expected ${epochHint}, got ${parsed.epoch}`)
    }
    const ask32 = base64ToBytes(parsed.askB64)
    if (ask32.length !== 32) {
      throw new Error("Passkey PRF slot unwrapped invalid ASK length")
    }
    return {
      accountId: parsed.accountId,
      epoch: parsed.epoch,
      ask32,
      aikKeyPair: {
        algorithm: parsed.aikAlgorithm,
        publicKey: base64ToBytes(parsed.aikPublicKeyB64),
        secretKey: base64ToBytes(parsed.aikSecretKeyB64)
      }
    }
  } finally {
    zeroizeBytes(kek)
  }
}

// Crockford Base32 encoding with 16-bit SHA-256 checksum (34 bytes = 55 chars, padded with 1 zero-bit -> 14x4 = 56 chars)
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const CROCKFORD_LOOKUP: Record<string, number> = {}
for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
  CROCKFORD_LOOKUP[CROCKFORD_ALPHABET[i]!] = i
}
CROCKFORD_LOOKUP["O"] = 0
CROCKFORD_LOOKUP["I"] = 1
CROCKFORD_LOOKUP["L"] = 1

const encodeCrockfordBase32 = (bytes: Uint8Array): string => {
  let bits = 0
  let value = 0
  let out = ""
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 31]!
      bits -= 5
    }
  }
  if (bits > 0) {
    out += CROCKFORD_ALPHABET[(value << (5 - bits)) & 31]!
  }
  return out
}

const decodeCrockfordBase32 = (input: string, expectedBytes: number): Uint8Array => {
  const clean = input.toUpperCase().replace(/[^0-9A-Z]/g, "")
  let bits = 0
  let value = 0
  const out = new Uint8Array(expectedBytes)
  let outIdx = 0
  for (let i = 0; i < clean.length; i++) {
    const v = CROCKFORD_LOOKUP[clean[i]!]
    if (v === undefined) {
      throw new Error(`Invalid recovery key character: ${clean[i]}`)
    }
    value = (value << 5) | v
    bits += 5
    if (bits >= 8 && outIdx < expectedBytes) {
      out[outIdx++] = (value >>> (bits - 8)) & 0xff
      bits -= 8
    }
  }
  if (outIdx !== expectedBytes) {
    throw new Error(`Recovery key length mismatch (decoded ${outIdx} bytes, expected ${expectedBytes})`)
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    throw new Error("Recovery key checksum verification failed (check for typos)")
  }
  return out
}

export interface RecoveryKey256 {
  readonly rawKey32: Uint8Array
  /** Human-readable Crockford Base32 recovery key with 16-bit checksum (`OA-XXXX-...`) */
  readonly formatted: string
}

export const formatRecoveryKey256 = (rawKey32: Uint8Array): string => {
  if (rawKey32.length !== 32) {
    throw new RangeError(`Recovery key must be 32 bytes (got ${rawKey32.length})`)
  }
  const checksum = sha256Bytes(utf8Encode("oa.e2ee.rk.chk.v1\0"), rawKey32).subarray(0, 2)
  const payload = concatBytes(rawKey32, checksum) // 34 bytes -> 55 Base32 chars
  const encoded = encodeCrockfordBase32(payload)
  const groups: Array<string> = []
  for (let i = 0; i < encoded.length; i += 5) {
    groups.push(encoded.slice(i, i + 5))
  }
  return `OA-${groups.join("-")}`
}

export const parseRecoveryKey256 = (formatted: string): Uint8Array => {
  const trimmed = formatted.trim().toUpperCase()
  const body = trimmed.startsWith("OA-") ? trimmed.slice(3) : trimmed
  const decoded = decodeCrockfordBase32(body, 34)
  const rawKey32 = decoded.slice(0, 32)
  const providedChk = decoded.subarray(32, 34)
  const expectedChk = sha256Bytes(utf8Encode("oa.e2ee.rk.chk.v1\0"), rawKey32).subarray(0, 2)
  if (!constantTimeEqual(providedChk, expectedChk)) {
    zeroizeBytes(rawKey32)
    throw new Error("Recovery key checksum verification failed (check for typos)")
  }
  return rawKey32
}

export const generateRecoveryKey256 = (): RecoveryKey256 => {
  const rawKey32 = randomBytes(32)
  return {
    rawKey32,
    formatted: formatRecoveryKey256(rawKey32)
  }
}

const normalizeRecoveryKeyBytes = (key: Uint8Array | string): Uint8Array =>
  typeof key === "string" ? parseRecoveryKey256(key) : new Uint8Array(key)

const deriveRecoveryKek = (rawKey32: Uint8Array, accountId: string): Uint8Array => {
  if (rawKey32.length !== 32) {
    throw new RangeError(`Recovery key must be 32 bytes (got ${rawKey32.length})`)
  }
  return hkdfSha256(
    rawKey32,
    new Uint8Array(0),
    utf8Encode(`oa.e2ee.recovery.v1:${accountId.trim()}`),
    32
  )
}

const recoverySlotAad = (accountId: string, epoch: number): string =>
  `oa.e2ee.recovery.slot.v1:${accountId}:e${epoch}`

export const wrapAccountKeysForRecoveryKey = (input: {
  readonly recoveryKey: Uint8Array | string
  readonly accountId: string
  readonly epoch: number
  readonly ask32: Uint8Array
  readonly aikKeyPair: AccountIdentityKeyPair
  readonly suiteId?: Oa3eSuiteId | undefined
}): string => {
  if (input.ask32.length !== 32) {
    throw new RangeError(`ASK must be 32 bytes (got ${input.ask32.length})`)
  }
  const rawKey = normalizeRecoveryKeyBytes(input.recoveryKey)
  const kek = deriveRecoveryKek(rawKey, input.accountId)
  try {
    const payload: WrappedAccountSlotPayload = {
      v: 1,
      accountId: input.accountId.trim(),
      epoch: input.epoch,
      askB64: bytesToBase64(input.ask32),
      aikAlgorithm: input.aikKeyPair.algorithm,
      aikPublicKeyB64: bytesToBase64(input.aikKeyPair.publicKey),
      aikSecretKeyB64: bytesToBase64(input.aikKeyPair.secretKey)
    }
    const sealed = sealOa3e(utf8Encode(JSON.stringify(payload)), {
      suiteId: input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20,
      epochId: input.epoch,
      epochBaseKey: kek,
      aad: recoverySlotAad(input.accountId.trim(), input.epoch)
    })
    return bytesToBase64(sealed)
  } finally {
    zeroizeBytes(rawKey)
    zeroizeBytes(kek)
  }
}

export const unwrapAccountKeysFromRecoveryKey = (input: {
  readonly envelopeB64: string
  readonly recoveryKey: Uint8Array | string
  readonly accountId: string
  readonly expectedEpoch?: number | undefined
}): UnwrappedAccountKeySlot => {
  const cleanAccount = input.accountId.trim()
  const rawKey = normalizeRecoveryKeyBytes(input.recoveryKey)
  const kek = deriveRecoveryKek(rawKey, cleanAccount)
  try {
    const raw = base64ToBytes(input.envelopeB64)
    const headerEpoch =
      input.expectedEpoch !== undefined
        ? input.expectedEpoch
        : Number(new DataView(raw.buffer, raw.byteOffset + 7, 8).getBigUint64(0, false))
    const opened = openOa3e(raw, {
      epochBaseKey: kek,
      aad: recoverySlotAad(cleanAccount, headerEpoch)
    })
    const decodedOpt = Schema.decodeUnknownOption(WrappedAccountSlotPayloadJsonSchema)(
      UTF8_DECODER.decode(opened.plaintext)
    )
    zeroizeBytes(opened.plaintext)
    if (Option.isNone(decodedOpt) || decodedOpt.value.accountId !== cleanAccount) {
      throw new Error("Malformed Recovery Kit key slot payload")
    }
    const parsed = decodedOpt.value
    if (input.expectedEpoch !== undefined && parsed.epoch !== input.expectedEpoch) {
      throw new Error(
        `Recovery Kit slot epoch mismatch: expected ${input.expectedEpoch}, got ${parsed.epoch}`
      )
    }
    const ask32 = base64ToBytes(parsed.askB64)
    if (ask32.length !== 32) {
      throw new Error("Recovery Kit slot unwrapped invalid ASK length")
    }
    return {
      accountId: parsed.accountId,
      epoch: parsed.epoch,
      ask32,
      aikKeyPair: {
        algorithm: parsed.aikAlgorithm,
        publicKey: base64ToBytes(parsed.aikPublicKeyB64),
        secretKey: base64ToBytes(parsed.aikSecretKeyB64)
      }
    }
  } finally {
    zeroizeBytes(rawKey)
    zeroizeBytes(kek)
  }
}

// ---------------------------------------------------------------------------
// Epoch Creation, Rotation & Chain Verification
// ---------------------------------------------------------------------------

export interface CreateEpochResult {
  readonly epochRecord: SignedEpochDirectoryRecord
  readonly directory: EpochDirectoryPayload
  readonly ask32: Uint8Array
  readonly bundles: ReadonlyArray<WrappedKeyBundleRecord>
}

const buildBundlesForEpoch = (input: {
  readonly accountId: string
  readonly epoch: number
  readonly ask32: Uint8Array
  readonly aikKeyPair: AccountIdentityKeyPair
  readonly activeDevices: ReadonlyArray<EpochDirectoryDeviceEntry>
  readonly suiteId: Oa3eSuiteId
  readonly passkeyPrfSlots?: ReadonlyArray<PasskeyPrfSlotConfig> | undefined
  readonly recoveryKitSlots?: ReadonlyArray<RecoveryKitSlotConfig> | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}): ReadonlyArray<WrappedKeyBundleRecord> => {
  const bundles: Array<WrappedKeyBundleRecord> = []
  for (const dev of input.activeDevices) {
    bundles.push({
      targetId: `dev:${dev.deviceId}`,
      targetKind: "device",
      wrappedKeyEnvelopeB64: wrapDeviceEpochKey({
        accountId: input.accountId,
        epoch: input.epoch,
        deviceId: dev.deviceId,
        deviceKemPublicKey: base64ToBytes(dev.kemPublicKeyB64),
        ask32: input.ask32,
        suiteId: dev.suiteId,
        provider: input.provider
      })
    })
  }
  for (const slot of input.passkeyPrfSlots ?? []) {
    bundles.push({
      targetId: `prf:${slot.credentialId.trim()}`,
      targetKind: "passkey_prf",
      wrappedKeyEnvelopeB64: wrapAccountKeysForPasskeyPrf({
        prfOutput32: slot.prfOutput32,
        accountId: input.accountId,
        epoch: input.epoch,
        ask32: input.ask32,
        aikKeyPair: input.aikKeyPair,
        suiteId: input.suiteId
      })
    })
  }
  for (const rk of input.recoveryKitSlots ?? []) {
    bundles.push({
      targetId: (rk.targetId ?? "recovery_kit").trim(),
      targetKind: "recovery_kit",
      wrappedKeyEnvelopeB64: wrapAccountKeysForRecoveryKey({
        recoveryKey: rk.recoveryKey,
        accountId: input.accountId,
        epoch: input.epoch,
        ask32: input.ask32,
        aikKeyPair: input.aikKeyPair,
        suiteId: input.suiteId
      })
    })
  }
  return bundles
}

export const createInitialAccountEpoch = (input: {
  readonly accountId: string
  readonly aikKeyPair: AccountIdentityKeyPair
  readonly foundingDevices: ReadonlyArray<EpochDirectoryDeviceEntry>
  readonly ask1?: Uint8Array | undefined
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly passkeyPrfSlots?: ReadonlyArray<PasskeyPrfSlotConfig> | undefined
  readonly recoveryKitSlots?: ReadonlyArray<RecoveryKitSlotConfig> | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}): CreateEpochResult => {
  const cleanAccount = input.accountId.trim()
  if (cleanAccount.length === 0) throw new Error("accountId must be non-empty")
  const devices = canonicalSortDevices(input.foundingDevices)
  if (devices.length === 0) {
    throw new Error("createInitialAccountEpoch requires at least one founding device")
  }
  const suiteId = input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20
  const ask32 = input.ask1 ? new Uint8Array(input.ask1) : randomBytes(32)
  if (ask32.length !== 32) {
    throw new RangeError(`ASK_1 must be 32 bytes (got ${ask32.length})`)
  }

  const directory: EpochDirectoryPayload = {
    v: 1,
    accountId: cleanAccount,
    epoch: 1,
    minWriteEpoch: 1,
    suiteId,
    prevEpochHash: "",
    aikPublicKeyB64: bytesToBase64(input.aikKeyPair.publicKey),
    devices,
    revokedDeviceIds: []
  }
  const epochDirectoryJson = JSON.stringify(directory)
  const directorySig = signHybridDomain(
    input.aikKeyPair,
    "epoch-directory",
    epochSigInputBytes({
      accountId: cleanAccount,
      epoch: 1,
      minWriteEpoch: 1,
      prevEpochHash: "",
      epochDirectoryJson
    }),
    input.provider
  )
  const epochHash = computeEpochHash({
    accountId: cleanAccount,
    epoch: 1,
    minWriteEpoch: 1,
    prevEpochHash: "",
    epochDirectoryJson,
    directorySig
  })

  const bundles = buildBundlesForEpoch({
    accountId: cleanAccount,
    epoch: 1,
    ask32,
    aikKeyPair: input.aikKeyPair,
    activeDevices: devices,
    suiteId,
    passkeyPrfSlots: input.passkeyPrfSlots,
    recoveryKitSlots: input.recoveryKitSlots,
    provider: input.provider
  })

  return {
    epochRecord: {
      accountId: cleanAccount,
      epoch: 1,
      minWriteEpoch: 1,
      prevEpochHash: "",
      epochDirectoryJson,
      directorySig,
      epochHash
    },
    directory,
    ask32,
    bundles
  }
}

export const rotateAccountEpoch = (input: {
  readonly accountId: string
  readonly aikKeyPair: AccountIdentityKeyPair
  readonly prevEpochRecord: Pick<
    SignedEpochDirectoryRecord,
    "epoch" | "minWriteEpoch" | "prevEpochHash" | "epochDirectoryJson" | "directorySig"
  > & { readonly accountId?: string | undefined; readonly epochHash?: string | undefined }
  readonly priorEpochKeys: ReadonlyMap<number, Uint8Array> | Readonly<Record<number, Uint8Array>>
  readonly activeDevices: ReadonlyArray<EpochDirectoryDeviceEntry>
  readonly revokedDeviceIds: ReadonlyArray<string>
  readonly nextAsk?: Uint8Array | undefined
  readonly suiteId?: Oa3eSuiteId | undefined
  readonly passkeyPrfSlots?: ReadonlyArray<PasskeyPrfSlotConfig> | undefined
  readonly recoveryKitSlots?: ReadonlyArray<RecoveryKitSlotConfig> | undefined
  readonly provider?: Oa3eCryptoProvider | undefined
}): CreateEpochResult => {
  const cleanAccount = input.accountId.trim()
  const prevEpoch = input.prevEpochRecord.epoch
  if (!Number.isInteger(prevEpoch) || prevEpoch < 1) {
    throw new RangeError(`Invalid previous epoch: ${prevEpoch}`)
  }
  const nextEpoch = prevEpoch + 1
  const suiteId = input.suiteId ?? OA3E_SUITE_MLKEM768_XCHACHA20

  const prevDir = Schema.decodeUnknownSync(PrevEpochDirectoryRevokedJsonSchema)(
    input.prevEpochRecord.epochDirectoryJson
  )
  const revokedSet = new Set(
    canonicalSortStrings([
      ...(prevDir.revokedDeviceIds ?? []),
      ...input.revokedDeviceIds
    ])
  )
  const devices = canonicalSortDevices(input.activeDevices)
  if (devices.length === 0) {
    throw new Error("rotateAccountEpoch requires at least one remaining active device")
  }
  for (const d of devices) {
    if (revokedSet.has(d.deviceId)) {
      throw new Error(`Revoked device ${d.deviceId} cannot remain in activeDevices`)
    }
  }

  const prevEpochHash =
    input.prevEpochRecord.epochHash ??
    computeEpochHash({
      accountId: input.prevEpochRecord.accountId ?? cleanAccount,
      epoch: input.prevEpochRecord.epoch,
      minWriteEpoch: input.prevEpochRecord.minWriteEpoch,
      prevEpochHash: input.prevEpochRecord.prevEpochHash,
      epochDirectoryJson: input.prevEpochRecord.epochDirectoryJson,
      directorySig: input.prevEpochRecord.directorySig
    })

  const ask32 = input.nextAsk ? new Uint8Array(input.nextAsk) : randomBytes(32)
  if (ask32.length !== 32) {
    throw new RangeError(`ASK_${nextEpoch} must be 32 bytes (got ${ask32.length})`)
  }

  const epochHistoryBoxEnc = sealEpochHistoryBox({
    accountId: cleanAccount,
    targetEpoch: nextEpoch,
    askCurrent32: ask32,
    priorEpochKeys: input.priorEpochKeys,
    suiteId
  })

  const directory: EpochDirectoryPayload = {
    v: 1,
    accountId: cleanAccount,
    epoch: nextEpoch,
    minWriteEpoch: nextEpoch,
    suiteId,
    prevEpochHash,
    aikPublicKeyB64: bytesToBase64(input.aikKeyPair.publicKey),
    devices,
    revokedDeviceIds: canonicalSortStrings([...revokedSet])
  }
  const epochDirectoryJson = JSON.stringify(directory)
  const directorySig = signHybridDomain(
    input.aikKeyPair,
    "epoch-directory",
    epochSigInputBytes({
      accountId: cleanAccount,
      epoch: nextEpoch,
      minWriteEpoch: nextEpoch,
      prevEpochHash,
      epochDirectoryJson
    }),
    input.provider
  )
  const epochHash = computeEpochHash({
    accountId: cleanAccount,
    epoch: nextEpoch,
    minWriteEpoch: nextEpoch,
    prevEpochHash,
    epochDirectoryJson,
    directorySig
  })

  const bundles = buildBundlesForEpoch({
    accountId: cleanAccount,
    epoch: nextEpoch,
    ask32,
    aikKeyPair: input.aikKeyPair,
    activeDevices: devices,
    suiteId,
    passkeyPrfSlots: input.passkeyPrfSlots,
    recoveryKitSlots: input.recoveryKitSlots,
    provider: input.provider
  })

  return {
    epochRecord: {
      accountId: cleanAccount,
      epoch: nextEpoch,
      minWriteEpoch: nextEpoch,
      prevEpochHash,
      epochDirectoryJson,
      directorySig,
      epochHash,
      epochHistoryBoxEnc
    },
    directory,
    ask32,
    bundles
  }
}

export interface EpochChainRecordInput {
  readonly accountId: string
  readonly epoch: number
  readonly minWriteEpoch: number
  readonly prevEpochHash: string
  readonly epochDirectoryJson: string
  readonly directorySig: string
  readonly epochHistoryBoxEnc?: string | undefined
}

export interface VerifiedEpochHop {
  readonly record: EpochChainRecordInput
  readonly directory: EpochDirectoryPayload
  readonly epochHash: string
}

export interface VerifiedEpochChainResult {
  readonly latestEpoch: number
  readonly latestDirectory: EpochDirectoryPayload
  readonly latestEpochHash: string
  readonly hops: ReadonlyArray<VerifiedEpochHop>
}

/**
 * Walks an `EpochDirectory` chain in ascending order, verifying `prevEpochHash`
 * linkage, monotonic epochs, device public key hashes, revocation monotonicity,
 * and hybrid `Ed25519 + ML-DSA-65/87` `AIK` signature on EVERY hop.
 *
 * Refuses server rollback, skipped epochs, rogue device injection, or tampered history.
 */
export const verifyEpochDirectoryChain = (
  chain: ReadonlyArray<EpochChainRecordInput>,
  rootAikPublicKey: Uint8Array,
  options?: {
    readonly expectedAccountId?: string | undefined
    readonly anchor?: {
      readonly epoch: number
      readonly epochHash: string
      readonly minWriteEpoch?: number | undefined
      readonly revokedDeviceIds?: ReadonlyArray<string> | undefined
    } | undefined
    readonly provider?: Oa3eCryptoProvider | undefined
  }
): VerifiedEpochChainResult => {
  if (chain.length === 0) {
    throw new Error("EpochDirectory chain is empty")
  }
  const rootAikB64 = bytesToBase64(rootAikPublicKey)
  const expectedAccount = options?.expectedAccountId?.trim()

  let expectedEpoch = options?.anchor ? options.anchor.epoch + 1 : 1
  let expectedPrevHash = options?.anchor ? options.anchor.epochHash : ""
  let prevMinWriteEpoch = options?.anchor?.minWriteEpoch ?? 0
  const cumulativeRevoked = new Set<string>(options?.anchor?.revokedDeviceIds ?? [])
  const hops: Array<VerifiedEpochHop> = []

  for (const rec of chain) {
    if (rec.epoch !== expectedEpoch) {
      throw new Error(
        `EpochDirectory chain discontinuity or rollback: expected epoch ${expectedEpoch}, got ${rec.epoch}`
      )
    }
    if (rec.prevEpochHash !== expectedPrevHash) {
      throw new Error(
        `EpochDirectory prevEpochHash mismatch at epoch ${rec.epoch}: expected "${expectedPrevHash}", got "${rec.prevEpochHash}"`
      )
    }
    if (rec.minWriteEpoch < prevMinWriteEpoch || rec.minWriteEpoch > rec.epoch) {
      throw new Error(
        `EpochDirectory invalid minWriteEpoch ${rec.minWriteEpoch} at epoch ${rec.epoch}`
      )
    }
    if (expectedAccount !== undefined && rec.accountId !== expectedAccount) {
      throw new Error(
        `EpochDirectory accountId mismatch at epoch ${rec.epoch}: expected ${expectedAccount}, got ${rec.accountId}`
      )
    }

    const decodedDir = Schema.decodeUnknownOption(EpochDirectoryPayloadJsonSchema)(
      rec.epochDirectoryJson
    )
    if (Option.isNone(decodedDir)) {
      throw new Error(`Malformed epochDirectoryJson at epoch ${rec.epoch}`)
    }
    const dir = decodedDir.value as EpochDirectoryPayload
    if (
      dir.v !== 1 ||
      dir.accountId !== rec.accountId ||
      dir.epoch !== rec.epoch ||
      dir.minWriteEpoch !== rec.minWriteEpoch ||
      dir.prevEpochHash !== rec.prevEpochHash
    ) {
      throw new Error(`EpochDirectory JSON header mismatch at epoch ${rec.epoch}`)
    }
    if (dir.aikPublicKeyB64 !== rootAikB64) {
      throw new Error(`EpochDirectory AIK public key mismatch at epoch ${rec.epoch}`)
    }

    const suite = getOa3eSuiteSpec(dir.suiteId)
    const sigValid = verifyHybridDomain(
      rootAikPublicKey,
      "epoch-directory",
      epochSigInputBytes({
        accountId: rec.accountId,
        epoch: rec.epoch,
        minWriteEpoch: rec.minWriteEpoch,
        prevEpochHash: rec.prevEpochHash,
        epochDirectoryJson: rec.epochDirectoryJson
      }),
      rec.directorySig,
      suite.sig,
      options?.provider
    )
    if (!sigValid) {
      throw new Error(
        `EpochDirectory hybrid ${suite.sig} signature verification failed at epoch ${rec.epoch}`
      )
    }

    // Check revocation monotonicity (a previously revoked device can never be resurrected!)
    for (const revId of cumulativeRevoked) {
      if (!dir.revokedDeviceIds.includes(revId)) {
        throw new Error(
          `EpochDirectory dropped permanently revoked device ${revId} at epoch ${rec.epoch}`
        )
      }
    }
    for (const revId of dir.revokedDeviceIds) {
      cumulativeRevoked.add(revId)
    }

    // Validate every listed active device's hashes and ensure none is revoked
    const seenDevices = new Set<string>()
    for (const dev of dir.devices) {
      if (seenDevices.has(dev.deviceId)) {
        throw new Error(`Duplicate device ${dev.deviceId} in EpochDirectory(${rec.epoch})`)
      }
      seenDevices.add(dev.deviceId)
      if (cumulativeRevoked.has(dev.deviceId)) {
        throw new Error(
          `Rogue resurrection: revoked device ${dev.deviceId} listed as active in EpochDirectory(${rec.epoch})`
        )
      }
      const kemBytes = base64ToBytes(dev.kemPublicKeyB64)
      const sigBytes = base64ToBytes(dev.sigPublicKeyB64)
      if (sha256Hex(kemBytes) !== dev.kemPubHash || sha256Hex(sigBytes) !== dev.sigPubHash) {
        throw new Error(
          `Device ${dev.deviceId} public key hash mismatch in EpochDirectory(${rec.epoch})`
        )
      }
    }

    const epochHash = computeEpochHash({
      accountId: rec.accountId,
      epoch: rec.epoch,
      minWriteEpoch: rec.minWriteEpoch,
      prevEpochHash: rec.prevEpochHash,
      epochDirectoryJson: rec.epochDirectoryJson,
      directorySig: rec.directorySig
    })

    hops.push({ record: rec, directory: dir, epochHash })
    expectedEpoch = rec.epoch + 1
    expectedPrevHash = epochHash
    prevMinWriteEpoch = rec.minWriteEpoch
  }

  const last = hops[hops.length - 1]!
  return {
    latestEpoch: last.record.epoch,
    latestDirectory: last.directory,
    latestEpochHash: last.epochHash,
    hops
  }
}
