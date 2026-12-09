import { Schema } from "effect"
import {
  base64ToBytes,
  bytesToBase64,
  getDefaultOa3eCryptoProvider,
  type HybridSigKeyPair,
  type HybridSignature,
  type Oa3eCryptoProvider,
  type Oa3eSigAlgorithm
} from "./e2ee-v3.ts"
import { concatBytes, utf8Encode } from "./sha256.ts"

/**
 * Effect `Schema.fromJsonString` wire/storage codecs & hybrid domain signature helpers
 * for the 4-level hybrid post-quantum multi-device key hierarchy (`e2ee-key-hierarchy.ts`).
 */

export const requireE2eeProvider = (provider?: Oa3eCryptoProvider): Oa3eCryptoProvider => {
  const resolved = provider ?? getDefaultOa3eCryptoProvider()
  if (!resolved) {
    throw new Error(
      "E2EE key hierarchy operation requires an Oa3eCryptoProvider. " +
        "Pass `{ provider }` or call `setDefaultOa3eCryptoProvider(...)`."
    )
  }
  return resolved
}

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
  const p = requireE2eeProvider(provider)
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
    const p = requireE2eeProvider(provider)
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

export const HashRootPairingAnchorSchema = Schema.Struct({
  hashSigAlg: Schema.Literals([1, 2]),
  hashRootPkB64: Schema.String,
  roomIdHex: Schema.String,
  anchorSigB64: Schema.optional(Schema.String)
})

export const DeviceApprovalQrPayloadJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    accountId: Schema.String,
    deviceId: Schema.String,
    name: Schema.String,
    platform: Schema.String,
    suiteId: Schema.Number,
    kemPublicKeyB64: Schema.String,
    sigPublicKeyB64: Schema.String,
    kemPubHash: Schema.String,
    sigPubHash: Schema.String,
    sasCode: Schema.String,
    issuedAtMs: Schema.Number,
    expiresAtMs: Schema.Number,
    hashRootAnchor: Schema.optional(HashRootPairingAnchorSchema),
    selfSig: Schema.String
  })
)

export const EpochHistoryBoxPayloadJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    accountId: Schema.String,
    maxPriorEpoch: Schema.optional(Schema.Number),
    keys: Schema.Record(Schema.String, Schema.String)
  })
)

export const WrappedAccountSlotPayloadJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    accountId: Schema.String,
    epoch: Schema.Number,
    askB64: Schema.String,
    aikAlgorithm: Schema.Literals(["ed25519-ml-dsa-65", "ed25519-ml-dsa-87"]),
    aikPublicKeyB64: Schema.String,
    aikSecretKeyB64: Schema.String
  })
)

export const EpochDirectoryDeviceEntrySchema = Schema.Struct({
  deviceId: Schema.String,
  suiteId: Schema.Number,
  kemPublicKeyB64: Schema.String,
  sigPublicKeyB64: Schema.String,
  kemPubHash: Schema.String,
  sigPubHash: Schema.String
})

export const EpochDirectoryPayloadJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Literal(1),
    accountId: Schema.String,
    epoch: Schema.Number,
    minWriteEpoch: Schema.Number,
    suiteId: Schema.Number,
    prevEpochHash: Schema.String,
    aikPublicKeyB64: Schema.String,
    devices: Schema.Array(EpochDirectoryDeviceEntrySchema),
    revokedDeviceIds: Schema.Array(Schema.String)
  })
)

export const PrevEpochDirectoryRevokedJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    revokedDeviceIds: Schema.optional(Schema.Array(Schema.String))
  })
)
