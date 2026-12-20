import { Schema } from "effect"

export class TraceSellerSeedCustodyError extends Schema.TaggedError<TraceSellerSeedCustodyError>()(
  "TraceSellerSeedCustodyError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export class TraceSellerWalletError extends Schema.TaggedError<TraceSellerWalletError>()(
  "TraceSellerWalletError",
  {
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean
  }
) {}

export class TraceSellerWalletOutcomeUnknownError extends Schema.TaggedError<TraceSellerWalletOutcomeUnknownError>()(
  "TraceSellerWalletOutcomeUnknownError",
  {
    idempotencyUuid: Schema.String,
    message: Schema.String
  }
) {}

export class TraceSellerRedactionTripwireError extends Schema.TaggedError<TraceSellerRedactionTripwireError>()(
  "TraceSellerRedactionTripwireError",
  {
    trajectoryId: Schema.String,
    rule: Schema.String,
    line: Schema.Number,
    message: Schema.String
  }
) {}

export class TraceSellerTermsNotAcceptedError extends Schema.TaggedError<TraceSellerTermsNotAcceptedError>()(
  "TraceSellerTermsNotAcceptedError",
  {
    requiredTermsVersion: Schema.String,
    requiredTermsSha256: Schema.String,
    acceptedTermsVersion: Schema.NullOr(Schema.String),
    message: Schema.String
  }
) {}

export class TraceSellerBrokerError extends Schema.TaggedError<TraceSellerBrokerError>()(
  "TraceSellerBrokerError",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String
  }
) {}

export class TraceSellerVersionGateError extends Schema.TaggedError<TraceSellerVersionGateError>()(
  "TraceSellerVersionGateError",
  {
    detectedVersion: Schema.String,
    message: Schema.String
  }
) {}

export class TraceSellerInputError extends Schema.TaggedError<TraceSellerInputError>()(
  "TraceSellerInputError",
  {
    message: Schema.String
  }
) {}

export type TraceSellerError =
  | TraceSellerSeedCustodyError
  | TraceSellerWalletError
  | TraceSellerWalletOutcomeUnknownError
  | TraceSellerRedactionTripwireError
  | TraceSellerTermsNotAcceptedError
  | TraceSellerBrokerError
  | TraceSellerVersionGateError
  | TraceSellerInputError
