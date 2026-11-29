/**
 * Effect `Schema` surface for the OpenAgents `ProviderAdapter` contract (#28).
 *
 * Re-exports all zero-dependency runtime helpers, honest capability declarations,
 * structured usage-limit classifiers, 6-harness canonical normalizers, and
 * `TurnLifecycleSettler` from `./provider-adapter-core.ts`, and provides Effect
 * `Schema` codecs for control-plane APIs, token brokers, and tests.
 */
import { Schema } from "effect"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_UNKNOWN,
  CC_EV_USAGE,
  CC_EV_USER_MESSAGE,
  PROVIDER_HARNESSES,
  PROVIDER_PERMISSION_MODES
} from "./provider-adapter-core.ts"

export * from "./provider-adapter-core.ts"

export const ProviderHarnessSchema = Schema.Literals([...PROVIDER_HARNESSES])

export const ProviderPermissionModeSchema = Schema.Literals([...PROVIDER_PERMISSION_MODES])

export const ProviderCapabilitiesSchema = Schema.Struct({
  nativeFork: Schema.Boolean,
  nativeRollback: Schema.Boolean,
  midTurnSteer: Schema.Boolean,
  planCard: Schema.Boolean,
  permissionModes: Schema.Array(ProviderPermissionModeSchema),
  supportsCloud: Schema.Boolean,
  supportsLocal: Schema.Boolean
})

export const ProviderUsageLimitSchema = Schema.Struct({
  code: Schema.Literal("usage_limit"),
  provider: Schema.Literals(["anthropic", "openai", "google", "openagents", "unknown"]),
  scope: Schema.Literals(["rate_limit", "quota_exhausted", "overloaded", "capacity"]),
  message: Schema.String,
  httpStatus: Schema.optional(Schema.Number),
  retryable: Schema.Boolean,
  resetAtMs: Schema.optional(Schema.Number),
  retryAfterMs: Schema.optional(Schema.Number),
  windowKind: Schema.optional(
    Schema.Literals(["session", "daily", "weekly", "monthly", "minute", "unknown"])
  ),
  providerAccountId: Schema.optional(Schema.String)
})

/**
 * Request payload accepted by `POST /local/provider-token` (loopback token broker)
 * and `POST /api/internal/sandbox/provider-token` (control plane).
 */
export const ProviderTokenBrokerRequestSchema = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  forceRefresh: Schema.optional(Schema.Boolean)
})
export type ProviderTokenBrokerRequest = typeof ProviderTokenBrokerRequestSchema.Type

/**
 * Response payload returned by the short-lived single-session token broker.
 * Strictly contains ONLY short-lived access token material — NEVER `refreshToken`,
 * `clientSecret`, or `serviceAccountJson`.
 */
export const ProviderTokenBrokerResponseSchema = Schema.Struct({
  token: Schema.String,
  tokenType: Schema.Literal("Bearer"),
  expiresAtMs: Schema.optional(Schema.Number),
  provider: Schema.Literals(["anthropic", "openai", "google", "openagents"])
})
export type ProviderTokenBrokerResponse = typeof ProviderTokenBrokerResponseSchema.Type

export const CanonicalProviderUsageSchema = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  reasoning: Schema.Number,
  ttftMs: Schema.optional(Schema.Number),
  decodeMs: Schema.optional(Schema.Number)
})

export const CanonicalProviderEventSchema = Schema.Struct({
  kind: Schema.Literals([
    CC_EV_STARTED,
    CC_EV_USER_MESSAGE,
    CC_EV_THINKING_DELTA,
    CC_EV_TEXT_DELTA,
    CC_EV_TOOL_CALL,
    CC_EV_TOOL_PROGRESS,
    CC_EV_TOOL_RESULT,
    CC_EV_APPROVAL,
    CC_EV_USAGE,
    CC_EV_COMPLETED,
    CC_EV_FAILED,
    CC_EV_CANCELLED,
    CC_EV_UNKNOWN
  ]),
  text: Schema.optional(Schema.String),
  toolId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  diff: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  approvalStatus: Schema.optional(
    Schema.Literals(["", "requested", "approved", "denied", "steered"])
  ),
  ticket: Schema.optional(Schema.Number),
  question: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.String)),
  usage: Schema.optional(Schema.NullOr(CanonicalProviderUsageSchema)),
  stopReason: Schema.optional(Schema.String),
  createdAtMs: Schema.optional(Schema.Number)
})
export type CanonicalProviderEvent = typeof CanonicalProviderEventSchema.Type
