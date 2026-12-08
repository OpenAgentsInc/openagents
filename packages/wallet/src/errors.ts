import { Schema } from "effect"

/**
 * Failure where the SDK or policy definitively refused before any Spark leaf
 * or Lightning HTLC moved. Safe for the caller to re-quote.
 */
export class WalletNotSentError extends Schema.TaggedError<WalletNotSentError>()(
  "WalletNotSentError",
  {
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean
  }
) {}

/**
 * Failure where `sendPayment` was invoked and either timed out, crashed, or
 * returned an ambiguous outcome. MUST transition to `Pay.unknown` and resolve
 * strictly via `getPaymentByIdempotencyKey` under the SAME UUIDv5 key—NEVER
 * resend under a new idempotency key.
 */
export class WalletOutcomeUnknownError extends Schema.TaggedError<WalletOutcomeUnknownError>()(
  "WalletOutcomeUnknownError",
  {
    idempotencyUuid: Schema.String,
    message: Schema.String
  }
) {}

/**
 * Refusal returned by the Coax `#authority` policy core (`wallet-policy.wasm`).
 */
export class WalletPolicyRefusedError extends Schema.TaggedError<WalletPolicyRefusedError>()(
  "WalletPolicyRefusedError",
  {
    verdict: Schema.String,
    httpStatus: Schema.Number,
    writesReceipt: Schema.Boolean,
    message: Schema.String
  }
) {}

/**
 * Seed custody failure (missing, locked, unreadable, or unavailable).
 * Preserves distinct non-zero Keychain/custody status codes (`wallet-balance-policy.coax`).
 */
export class WalletSeedCustodyError extends Schema.TaggedError<WalletSeedCustodyError>()(
  "WalletSeedCustodyError",
  {
    status: Schema.Literals(["missing", "locked", "unreadable", "unavailable"]),
    statusCode: Schema.Number,
    message: Schema.String
  }
) {}

/**
 * Failed to instantiate or validate the Coax `wallet-policy.wasm` binary.
 */
export class WalletPolicyLoadError extends Schema.TaggedError<WalletPolicyLoadError>()(
  "WalletPolicyLoadError",
  {
    message: Schema.String
  }
) {}

export type WalletError =
  | WalletNotSentError
  | WalletOutcomeUnknownError
  | WalletPolicyRefusedError
  | WalletSeedCustodyError
  | WalletPolicyLoadError
