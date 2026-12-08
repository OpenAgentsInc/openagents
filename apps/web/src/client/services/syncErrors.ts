import { Schema } from "effect"

/**
 * Typed Effect v4 errors and persisted JSON envelope schemas for
 * client Convex sync and E2EE device/security services.
 */

export class ConvexSyncError extends Schema.TaggedError<ConvexSyncError>()(
  "ConvexSyncError",
  {
    endpoint: Schema.Literals(["query", "mutation"]),
    path: Schema.String,
    status: Schema.Number,
    errorMessage: Schema.optional(Schema.String),
    message: Schema.String
  }
) {}

export class ConvexAuthError extends Schema.TaggedError<ConvexAuthError>()(
  "ConvexAuthError",
  {
    status: Schema.Number,
    message: Schema.String
  }
) {}

export class E2eeKeyError extends Schema.TaggedError<E2eeKeyError>()(
  "E2eeKeyError",
  {
    operation: Schema.String,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class E2eeDeviceError extends Schema.TaggedError<E2eeDeviceError>()(
  "E2eeDeviceError",
  {
    deviceId: Schema.String,
    code: Schema.String,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class E2eeEpochError extends Schema.TaggedError<E2eeEpochError>()(
  "E2eeEpochError",
  {
    currentEpoch: Schema.Number,
    minWriteEpoch: Schema.optional(Schema.Number),
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class E2eeSecurityError extends Schema.TaggedError<E2eeSecurityError>()(
  "E2eeSecurityError",
  {
    operation: Schema.String,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export type E2eeServiceError =
  | E2eeKeyError
  | E2eeDeviceError
  | E2eeEpochError
  | E2eeSecurityError

export const toE2eeServiceError = (
  operation: string,
  error: unknown
): E2eeServiceError => {
  if (
    error instanceof E2eeKeyError ||
    error instanceof E2eeDeviceError ||
    error instanceof E2eeEpochError ||
    error instanceof E2eeSecurityError
  ) {
    return error
  }
  const message = error instanceof Error ? error.message : String(error)
  return new E2eeSecurityError({
    operation,
    reason: message,
    message
  })
}

export const StoredDeviceMetaSchema = Schema.Struct({
  deviceId: Schema.String,
  deviceName: Schema.String,
  platform: Schema.String,
  kemPubB64: Schema.String,
  kemSecB64: Schema.String,
  sigPubB64: Schema.String,
  sigSecB64: Schema.String,
  passkeyCredentialId: Schema.optional(Schema.NullOr(Schema.String)),
  e2eeEnabled: Schema.optional(Schema.Boolean)
})

export const StoredDeviceMetaJsonSchema = Schema.fromJsonString(StoredDeviceMetaSchema)

export const LocalLedgerStateSchema = Schema.Struct({
  devices: Schema.Array(Schema.Unknown),
  epochs: Schema.Array(Schema.Unknown),
  bundles: Schema.Array(Schema.Unknown)
})

export const LocalLedgerStateJsonSchema = Schema.fromJsonString(LocalLedgerStateSchema)
