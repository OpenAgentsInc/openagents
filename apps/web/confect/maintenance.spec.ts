import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";

export const CleanupBatchResultSchema = Schema.Struct({
  deletedCount: Schema.Number,
  hasMore: Schema.Boolean,
});

export const WebhookStateCleanupResultSchema = Schema.Struct({
  deletedCount: Schema.Number,
  deletedDeliveries: Schema.Number,
  deletedIterations: Schema.Number,
  hasMore: Schema.Boolean,
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupExpiredSyncOperations",
      args: () => ({
        retentionMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => CleanupBatchResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupStaleRevokedSessions",
      args: () => ({
        retentionMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => CleanupBatchResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupOrphanedStreamDeltas",
      args: () => ({
        retentionMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => CleanupBatchResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupEmptyDraftConversations",
      args: () => ({
        dryRun: Schema.optional(Schema.Boolean),
        minAgeMs: Schema.optional(Schema.Number),
      }),
      returns: () => CleanupBatchResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupExpiredWebhookState",
      args: () => ({
        prRetentionMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => WebhookStateCleanupResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupExpiredMcpCredentials",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => CleanupBatchResultSchema,
    }),
  );
