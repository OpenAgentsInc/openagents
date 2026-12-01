import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";

export const AuthRateLimitDecisionSchema = Schema.Struct({
  allowed: Schema.Boolean,
  policyName: Schema.String,
  count: Schema.Number,
  limit: Schema.Number,
  remaining: Schema.Number,
  windowSeconds: Schema.Number,
  resetSeconds: Schema.Number,
  resetAtMs: Schema.Number,
});

export const MagicVerifyFailureRecordSchema = Schema.Struct({
  shortCount: Schema.Number,
  shortLimit: Schema.Number,
  shortRemaining: Schema.Number,
  shortResetAtMs: Schema.Number,
  hourlyCount: Schema.Number,
  hourlyLimit: Schema.Number,
  hourlyRemaining: Schema.Number,
  hourlyResetAtMs: Schema.Number,
});

/**
 * Strictly server-internal Confect group for atomic per-email OTP rate-limit
 * accounting across serverless instances (#14215).
 * ZERO public queries or mutations are exposed.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "checkAndConsumeMagicStart",
      args: () => ({
        emailHash: Schema.String,
        limit: Schema.optional(Schema.Number),
        windowMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => AuthRateLimitDecisionSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "checkMagicVerifyAllowed",
      args: () => ({
        emailHash: Schema.String,
        shortLimit: Schema.optional(Schema.Number),
        shortWindowMs: Schema.optional(Schema.Number),
        hourlyLimit: Schema.optional(Schema.Number),
        hourlyWindowMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => AuthRateLimitDecisionSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordMagicVerifyFailure",
      args: () => ({
        emailHash: Schema.String,
        shortLimit: Schema.optional(Schema.Number),
        shortWindowMs: Schema.optional(Schema.Number),
        hourlyLimit: Schema.optional(Schema.Number),
        hourlyWindowMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => MagicVerifyFailureRecordSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "resetMagicVerify",
      args: () => ({
        emailHash: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          cleared: Schema.Number,
        }),
    }),
  );
