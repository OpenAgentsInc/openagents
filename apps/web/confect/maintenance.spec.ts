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

export const IdRewriteEntrySchema = Schema.Struct({
  oldId: Schema.String,
  newId: Schema.String,
  label: Schema.String,
});

export const MigrateUuidResultSchema = Schema.Struct({
  dryRun: Schema.Boolean,
  teamsMigrated: Schema.Number,
  teamMembersUpdated: Schema.Number,
  teamInvitationsMigrated: Schema.Number,
  environmentsMigrated: Schema.Number,
  projectsMigrated: Schema.Number,
  conversationsMigrated: Schema.Number,
  turnsUpdated: Schema.Number,
  turnEventsUpdated: Schema.Number,
  streamDeltasUpdated: Schema.Number,
  pullRequestsMigrated: Schema.Number,
  libraryItemsMigrated: Schema.Number,
  routinesMigrated: Schema.Number,
  routineRunsMigrated: Schema.Number,
  connectorsMigrated: Schema.Number,
  projectActivityUpdated: Schema.Number,
  memoryFactsUpdated: Schema.Number,
  memoryEventsUpdated: Schema.Number,
  teamRewrites: Schema.Array(IdRewriteEntrySchema),
  projectRewrites: Schema.Array(IdRewriteEntrySchema),
  conversationRewrites: Schema.Array(IdRewriteEntrySchema),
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
      name: "migrateUserFacingIdsToUuids",
      args: () => ({
        dryRun: Schema.optional(Schema.Boolean),
      }),
      returns: () => MigrateUuidResultSchema,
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
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupDuplicateRoutineConversations",
      args: () => ({
        dryRun: Schema.optional(Schema.Boolean),
        archiveAll: Schema.optional(Schema.Boolean),
      }),
      returns: () => CleanupBatchResultSchema,
    }),
  );
