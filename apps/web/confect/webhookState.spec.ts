import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";

export const ClaimDeliveryResultSchema = Schema.Struct({
  claimed: Schema.Boolean,
  duplicate: Schema.Boolean,
  deliveryId: Schema.String,
  receivedMs: Schema.Number,
  expiresAtMs: Schema.Number,
});

export const TryIncrementPrFixIterationResultSchema = Schema.Struct({
  allowed: Schema.Boolean,
  currentIterations: Schema.Number,
  nextIteration: Schema.Number,
  limit: Schema.Number,
});

export const GetPrFixIterationResultSchema = Schema.Struct({
  iterations: Schema.Number,
  updatedMs: Schema.NullOr(Schema.Number),
});

/**
 * Strictly server-internal Confect group for atomic GitHub webhook delivery
 * deduplication and per-PR CI auto-fix circuit-breaker tracking.
 * ZERO public queries or mutations are exposed.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "claimDeliveryInternal",
      args: () => ({
        deliveryId: Schema.String,
        eventName: Schema.optional(Schema.String),
        ttlMs: Schema.optional(Schema.Number),
      }),
      returns: () => ClaimDeliveryResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "hasDeliveryInternal",
      args: () => ({
        deliveryId: Schema.String,
      }),
      returns: () => Schema.Boolean,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "tryIncrementPrFixIterationInternal",
      args: () => ({
        repoSlug: Schema.String,
        prNumber: Schema.Number,
        maxIterations: Schema.optional(Schema.Number),
        projectId: Schema.optional(Schema.String),
        reason: Schema.optional(Schema.String),
      }),
      returns: () => TryIncrementPrFixIterationResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPrFixIterationInternal",
      args: () => ({
        repoSlug: Schema.String,
        prNumber: Schema.Number,
      }),
      returns: () => GetPrFixIterationResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "resetPrFixIterationInternal",
      args: () => ({
        repoSlug: Schema.String,
        prNumber: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          reset: Schema.Boolean,
        }),
    }),
  );
