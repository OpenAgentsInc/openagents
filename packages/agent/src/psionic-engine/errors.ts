/**
 * Typed Effect v4 `Schema.TaggedError` domain errors for `PsionicEngine`.
 *
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import * as Data from "effect/Data"
import * as Schema from "effect/Schema"

export class PsionicSessionClosedError extends Schema.TaggedError<PsionicSessionClosedError>()(
  "PsionicEngine.SessionClosedError",
  {
    sessionId: Schema.String,
    message: Schema.String
  }
) {}

export class PsionicTurnAbortedError extends Schema.TaggedError<PsionicTurnAbortedError>()(
  "PsionicEngine.TurnAbortedError",
  {
    sessionId: Schema.String,
    turnId: Schema.String,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class PsionicPolicyDeniedError extends Schema.TaggedError<PsionicPolicyDeniedError>()(
  "PsionicEngine.PolicyDeniedError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export class PsionicHookBlockedError extends Schema.TaggedError<PsionicHookBlockedError>()(
  "PsionicEngine.HookBlockedError",
  {
    hookEvent: Schema.String,
    hookName: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export class PsionicProviderStreamError extends Schema.TaggedError<PsionicProviderStreamError>()(
  "PsionicEngine.ProviderStreamError",
  {
    provider: Schema.String,
    status: Schema.optionalKey(Schema.Number),
    retryable: Schema.Boolean,
    message: Schema.String
  }
) {}

export class PsionicToolInputError extends Schema.TaggedError<PsionicToolInputError>()(
  "PsionicEngine.ToolInputError",
  {
    toolName: Schema.String,
    message: Schema.String
  }
) {}

export class PsionicToolPermissionError extends Schema.TaggedError<PsionicToolPermissionError>()(
  "PsionicEngine.ToolPermissionError",
  {
    toolName: Schema.String,
    behavior: Schema.Literals(["deny", "defer"]),
    preview: Schema.String,
    message: Schema.String
  }
) {}

export class PsionicToolExecutionError extends Schema.TaggedError<PsionicToolExecutionError>()(
  "PsionicEngine.ToolExecutionError",
  {
    toolName: Schema.String,
    toolCallId: Schema.String,
    message: Schema.String
  }
) {}

export class PsionicTaskNotFoundError extends Schema.TaggedError<PsionicTaskNotFoundError>()(
  "PsionicEngine.TaskNotFoundError",
  {
    taskId: Schema.String,
    message: Schema.String
  }
) {}

export const TurnTimeoutDimension = Schema.Literals([
  "total",
  "step",
  "firstOutputChunk",
  "interOutputChunk",
  "tool"
])
export type TurnTimeoutDimension = typeof TurnTimeoutDimension.Type

export class PsionicStreamTimeoutError extends Schema.TaggedError<PsionicStreamTimeoutError>()(
  "PsionicEngine.StreamTimeoutError",
  {
    dimension: TurnTimeoutDimension,
    budgetMs: Schema.Number,
    round: Schema.Int,
    toolName: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export class PsionicTransportCauseError extends Data.TaggedError(
  "PsionicEngine.TransportCauseError"
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export const toTransportCauseError = (cause: unknown): PsionicTransportCauseError =>
  cause instanceof PsionicTransportCauseError
    ? cause
    : new PsionicTransportCauseError({
        message: cause instanceof Error ? cause.message : String(cause),
        cause
      })

export type PsionicEngineError =
  | PsionicSessionClosedError
  | PsionicTurnAbortedError
  | PsionicPolicyDeniedError
  | PsionicHookBlockedError
  | PsionicProviderStreamError
  | PsionicStreamTimeoutError
  | PsionicToolInputError
  | PsionicToolPermissionError
  | PsionicToolExecutionError
  | PsionicTaskNotFoundError
