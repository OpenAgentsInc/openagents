import { Schema } from "effect"

export class SovereignCoreError extends Schema.TaggedError<SovereignCoreError>()(
  "SovereignCoreError",
  {
    operation: Schema.String,
    code: Schema.Number,
    message: Schema.String
  }
) {}

export class SovereignRelayError extends Schema.TaggedError<SovereignRelayError>()(
  "SovereignRelayError",
  {
    relayUrl: Schema.String,
    code: Schema.optional(Schema.String),
    message: Schema.String
  }
) {}

export class SovereignBifrostError extends Schema.TaggedError<SovereignBifrostError>()(
  "SovereignBifrostError",
  {
    sessionId: Schema.String,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class SovereignTreasuryRefusedError extends Schema.TaggedError<SovereignTreasuryRefusedError>()(
  "SovereignTreasuryRefusedError",
  {
    code: Schema.Number,
    cutoffTier: Schema.Number,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class SovereignComputeError extends Schema.TaggedError<SovereignComputeError>()(
  "SovereignComputeError",
  {
    jobId: Schema.String,
    message: Schema.String
  }
) {}

export class SovereignSpawnError extends Schema.TaggedError<SovereignSpawnError>()(
  "SovereignSpawnError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export class SovereignBrokerError extends Schema.TaggedError<SovereignBrokerError>()(
  "SovereignBrokerError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}
