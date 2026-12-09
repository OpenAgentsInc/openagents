import { Schema } from "effect"

/**
 * Effect `Schema.fromJsonString` wire/storage codecs for the 4-level hybrid
 * post-quantum multi-device key hierarchy (`e2ee-key-hierarchy.ts`).
 */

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
