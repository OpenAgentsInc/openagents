// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Typed Effect v4 domain errors for HTTP sidecar process supervision,
 * Psionic local model storage/verification, and P2P swarm transfers (#14499).
 */
import { Schema } from "effect"

export class SidecarPortUnavailableError extends Schema.TaggedError<SidecarPortUnavailableError>()(
  "SidecarPortUnavailableError",
  {
    sidecarName: Schema.String,
    rangeStart: Schema.optional(Schema.Number),
    rangeEnd: Schema.optional(Schema.Number),
    message: Schema.String
  }
) {}

export class SidecarSpawnError extends Schema.TaggedError<SidecarSpawnError>()(
  "SidecarSpawnError",
  {
    sidecarName: Schema.String,
    command: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class SidecarEarlyExitError extends Schema.TaggedError<SidecarEarlyExitError>()(
  "SidecarEarlyExitError",
  {
    sidecarName: Schema.String,
    exitCode: Schema.NullOr(Schema.Number),
    exitSignal: Schema.NullOr(Schema.String),
    logTail: Schema.Array(Schema.String),
    message: Schema.String
  }
) {}

export class SidecarHealthTimeoutError extends Schema.TaggedError<SidecarHealthTimeoutError>()(
  "SidecarHealthTimeoutError",
  {
    sidecarName: Schema.String,
    timeoutMs: Schema.Number,
    logTail: Schema.Array(Schema.String),
    message: Schema.String
  }
) {}

export class SidecarProcessStopError extends Schema.TaggedError<SidecarProcessStopError>()(
  "SidecarProcessStopError",
  {
    sidecarName: Schema.String,
    pid: Schema.NullOr(Schema.Number),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export type SidecarSupervisorError =
  | SidecarPortUnavailableError
  | SidecarSpawnError
  | SidecarEarlyExitError
  | SidecarHealthTimeoutError
  | SidecarProcessStopError

export class ModelDownloadError extends Schema.TaggedError<ModelDownloadError>()(
  "ModelDownloadError",
  {
    variantId: Schema.String,
    url: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Number),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class ModelVerificationError extends Schema.TaggedError<ModelVerificationError>()(
  "ModelVerificationError",
  {
    variantId: Schema.String,
    filePath: Schema.optional(Schema.String),
    expectedSha256: Schema.optional(Schema.String),
    actualSha256: Schema.optional(Schema.String),
    message: Schema.String
  }
) {}

export class ModelDiskSpaceError extends Schema.TaggedError<ModelDiskSpaceError>()(
  "ModelDiskSpaceError",
  {
    variantId: Schema.String,
    requiredBytes: Schema.Number,
    availableBytes: Schema.Number,
    message: Schema.String
  }
) {}

export class ModelManifestError extends Schema.TaggedError<ModelManifestError>()(
  "ModelManifestError",
  {
    variantId: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class SwarmTransferError extends Schema.TaggedError<SwarmTransferError>()(
  "SwarmTransferError",
  {
    infohash: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export type PsionicStoreError =
  | ModelDownloadError
  | ModelVerificationError
  | ModelDiskSpaceError
  | ModelManifestError
  | SwarmTransferError
