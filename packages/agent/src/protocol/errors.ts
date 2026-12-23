/**
 * Shared Effect v4 `Schema.TaggedError` protocol errors with `httpApiStatus` annotations
 * for `PsionicApi` (`Wave 4A` / `#14808`).
 *
 * Adapted from `anomalyco/opencode` (`packages/protocol/src/errors.ts`, MIT).
 * Pure local protocol — zero cloud URLs or third-party provider imports.
 */
import * as Schema from "effect/Schema"

export class InvalidRequestError extends Schema.TaggedError<InvalidRequestError>()(
  "InvalidRequestError",
  {
    message: Schema.String,
    field: Schema.optional(Schema.String)
  },
  { httpApiStatus: 400 }
) {}

export class UnauthorizedServerError extends Schema.TaggedError<UnauthorizedServerError>()(
  "UnauthorizedServerError",
  {
    message: Schema.String
  },
  { httpApiStatus: 401 }
) {}

export class NonLoopbackForbiddenError extends Schema.TaggedError<NonLoopbackForbiddenError>()(
  "NonLoopbackForbiddenError",
  {
    url: Schema.String,
    message: Schema.String
  },
  { httpApiStatus: 403 }
) {}

export class SessionNotFoundError extends Schema.TaggedError<SessionNotFoundError>()(
  "SessionNotFoundError",
  {
    sessionID: Schema.String,
    message: Schema.String
  },
  { httpApiStatus: 404 }
) {}

export class ApprovalNotFoundError extends Schema.TaggedError<ApprovalNotFoundError>()(
  "ApprovalNotFoundError",
  {
    sessionID: Schema.String,
    approvalID: Schema.String,
    message: Schema.String
  },
  { httpApiStatus: 404 }
) {}

export class SessionBusyError extends Schema.TaggedError<SessionBusyError>()(
  "SessionBusyError",
  {
    sessionID: Schema.String,
    message: Schema.String
  },
  { httpApiStatus: 409 }
) {}

export class ApprovalAlreadySettledError extends Schema.TaggedError<ApprovalAlreadySettledError>()(
  "ApprovalAlreadySettledError",
  {
    sessionID: Schema.String,
    approvalID: Schema.String,
    settledDecision: Schema.optional(Schema.String),
    message: Schema.String
  },
  { httpApiStatus: 409 }
) {}

export class DirtyCheckoutConflictError extends Schema.TaggedError<DirtyCheckoutConflictError>()(
  "DirtyCheckoutConflictError",
  {
    sessionID: Schema.String,
    cwd: Schema.String,
    conflictingFiles: Schema.Array(Schema.String),
    siblingSessionIDs: Schema.optional(Schema.Array(Schema.String)),
    message: Schema.String
  },
  { httpApiStatus: 409 }
) {}

export class ActiveExternalWriterError extends Schema.TaggedError<ActiveExternalWriterError>()(
  "ActiveExternalWriterError",
  {
    catalogId: Schema.String,
    harness: Schema.String,
    controlMode: Schema.String,
    message: Schema.String
  },
  { httpApiStatus: 409 }
) {}

export class SubscriberOverflowError extends Schema.TaggedError<SubscriberOverflowError>()(
  "SubscriberOverflowError",
  {
    capacity: Schema.Int,
    message: Schema.String
  },
  { httpApiStatus: 503 }
) {}

export class ServerShuttingDownError extends Schema.TaggedError<ServerShuttingDownError>()(
  "ServerShuttingDownError",
  {
    message: Schema.String
  },
  { httpApiStatus: 503 }
) {}

export const PsionicProtocolErrorSchema = Schema.Union([
  InvalidRequestError,
  UnauthorizedServerError,
  NonLoopbackForbiddenError,
  SessionNotFoundError,
  ApprovalNotFoundError,
  SessionBusyError,
  ApprovalAlreadySettledError,
  DirtyCheckoutConflictError,
  ActiveExternalWriterError,
  SubscriberOverflowError,
  ServerShuttingDownError
])

export type PsionicProtocolError =
  | InvalidRequestError
  | UnauthorizedServerError
  | NonLoopbackForbiddenError
  | SessionNotFoundError
  | ApprovalNotFoundError
  | SessionBusyError
  | ApprovalAlreadySettledError
  | DirtyCheckoutConflictError
  | ActiveExternalWriterError
  | SubscriberOverflowError
  | ServerShuttingDownError
