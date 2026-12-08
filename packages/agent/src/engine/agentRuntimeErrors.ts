// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Typed Effect v4 domain errors for core `@openagentsinc/agent` runtime orchestrators (#14501).
 */
import { Schema } from "effect"

export class AgentEngineBootError extends Schema.TaggedError<AgentEngineBootError>()(
  "AgentEngineBootError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class AgentTurnError extends Schema.TaggedError<AgentTurnError>()(
  "AgentTurnError",
  {
    sessionId: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class SessionMcpHostError extends Schema.TaggedError<SessionMcpHostError>()(
  "SessionMcpHostError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class ExternalDelegateError extends Schema.TaggedError<ExternalDelegateError>()(
  "ExternalDelegateError",
  {
    delegate: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class LspWorkspaceError extends Schema.TaggedError<LspWorkspaceError>()(
  "LspWorkspaceError",
  {
    workspaceRoot: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class RemoteTunnelError extends Schema.TaggedError<RemoteTunnelError>()(
  "RemoteTunnelError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export class DaemonRunnerError extends Schema.TaggedError<DaemonRunnerError>()(
  "DaemonRunnerError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect())
  }
) {}

export type AgentRuntimeError =
  | AgentEngineBootError
  | AgentTurnError
  | SessionMcpHostError
  | ExternalDelegateError
  | LspWorkspaceError
  | RemoteTunnelError
  | DaemonRunnerError

export const toAgentTurnError = (err: unknown): AgentTurnError =>
  err instanceof AgentTurnError
    ? err
    : new AgentTurnError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })
