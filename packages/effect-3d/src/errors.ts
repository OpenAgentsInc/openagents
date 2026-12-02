import { Schema } from "effect"

export class GpuUnavailableError extends Schema.TaggedError<GpuUnavailableError>()(
  "GpuUnavailableError",
  {
    backend: Schema.String,
    reason: Schema.String
  }
) {}

export class ShaderCompileError extends Schema.TaggedError<ShaderCompileError>()(
  "ShaderCompileError",
  {
    label: Schema.String,
    diagnostics: Schema.Array(Schema.String)
  }
) {}

export class PipelineCompileError extends Schema.TaggedError<PipelineCompileError>()(
  "PipelineCompileError",
  {
    label: Schema.String,
    stage: Schema.String,
    reason: Schema.String
  }
) {}

export class PickingError extends Schema.TaggedError<PickingError>()(
  "PickingError",
  {
    backend: Schema.String,
    reason: Schema.String
  }
) {}

export class OutOfVramError extends Schema.TaggedError<OutOfVramError>()(
  "OutOfVramError",
  {
    label: Schema.String,
    requestedBytes: Schema.Number,
    budgetBytes: Schema.Number,
    allocatedBytes: Schema.Number
  }
) {}

export class AssetLoadError extends Schema.TaggedError<AssetLoadError>()(
  "AssetLoadError",
  {
    uri: Schema.String,
    reason: Schema.String
  }
) {}

export type Effect3dError =
  | GpuUnavailableError
  | ShaderCompileError
  | PipelineCompileError
  | PickingError
  | OutOfVramError
  | AssetLoadError
