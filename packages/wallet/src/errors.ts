import { Schema } from "effect"

export class WalletCustodyError extends Schema.TaggedError<WalletCustodyError>()(
  "WalletCustodyError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export class WalletSdkError extends Schema.TaggedError<WalletSdkError>()(
  "WalletSdkError",
  {
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean
  }
) {}

export class WalletPolicyError extends Schema.TaggedError<WalletPolicyError>()(
  "WalletPolicyError",
  {
    code: Schema.String,
    message: Schema.String,
    requestedSats: Schema.Number,
    limitSats: Schema.optional(Schema.Number)
  }
) {}

export class WalletOutcomeUnknownError extends Schema.TaggedError<WalletOutcomeUnknownError>()(
  "WalletOutcomeUnknownError",
  {
    idempotencyUuid: Schema.String,
    message: Schema.String
  }
) {}

export class WalletValidationError extends Schema.TaggedError<WalletValidationError>()(
  "WalletValidationError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export type WalletError =
  | WalletCustodyError
  | WalletSdkError
  | WalletPolicyError
  | WalletOutcomeUnknownError
  | WalletValidationError
