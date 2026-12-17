import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import refs from "./_generated/refs";
import schema from "./_generated/schema";
import {
  DatabaseReader,
  DatabaseWriter,
  Scheduler,
} from "./_generated/services";
import maintenanceSpec from "./maintenance.spec";
import {
  MAINTENANCE_DELETE_BATCH_SIZE,
  ORPHAN_STREAM_DELTA_RETENTION_MS,
  PR_FIX_ITERATION_RETENTION_MS,
  REVOKED_SESSION_RETENTION_MS,
  SYNC_OP_RETENTION_MS,
} from "./shared/schemas";

const clampBatch = (batchSize: number | undefined): number =>
  batchSize !== undefined && Number.isFinite(batchSize) && batchSize >= 1
    ? Math.min(Math.floor(batchSize), 500)
    : MAINTENANCE_DELETE_BATCH_SIZE;

const cleanupExpiredSyncOperations = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupExpiredSyncOperations",
  ({ batchSize, retentionMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;

      const budget = clampBatch(batchSize);
      const cutoffMs = Date.now() - (retentionMs ?? SYNC_OP_RETENTION_MS);

      const expired = yield* reader
        .table("syncOperations")
        .index("by_created", (q) => q.lt("createdMs", cutoffMs), "asc")
        .take(budget)
        .pipe(Effect.orDie);

      for (const doc of expired) {
        yield* writer.table("syncOperations").delete(doc._id);
      }

      const hasMore = expired.length >= budget;
      if (hasMore) {
        yield* scheduler.runAfter(
          Duration.zero,
          refs.internal.maintenance.cleanupExpiredSyncOperations,
          {
            ...(retentionMs !== undefined ? { retentionMs } : {}),
            batchSize: budget,
          },
        );
      }

      return { deletedCount: expired.length, hasMore };
    }),
);

const cleanupStaleRevokedSessions = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupStaleRevokedSessions",
  ({ batchSize, retentionMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;

      const budget = clampBatch(batchSize);
      const cutoffMs =
        Date.now() - (retentionMs ?? REVOKED_SESSION_RETENTION_MS);

      const stale = yield* reader
        .table("revokedSessions")
        .index("by_revokedAt", (q) => q.lt("revokedAtMs", cutoffMs), "asc")
        .take(budget)
        .pipe(Effect.orDie);

      for (const doc of stale) {
        yield* writer.table("revokedSessions").delete(doc._id);
      }

      const hasMore = stale.length >= budget;
      if (hasMore) {
        yield* scheduler.runAfter(
          Duration.zero,
          refs.internal.maintenance.cleanupStaleRevokedSessions,
          {
            ...(retentionMs !== undefined ? { retentionMs } : {}),
            batchSize: budget,
          },
        );
      }

      return { deletedCount: stale.length, hasMore };
    }),
);

const cleanupOrphanedStreamDeltas = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupOrphanedStreamDeltas",
  ({ batchSize, retentionMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;

      const budget = clampBatch(batchSize);
      const cutoffMs =
        Date.now() - (retentionMs ?? ORPHAN_STREAM_DELTA_RETENTION_MS);

      const orphaned = yield* reader
        .table("streamDeltas")
        .index("by_created", (q) => q.lt("createdMs", cutoffMs), "asc")
        .take(budget)
        .pipe(Effect.orDie);

      for (const doc of orphaned) {
        yield* writer.table("streamDeltas").delete(doc._id);
      }

      const hasMore = orphaned.length >= budget;
      if (hasMore) {
        yield* scheduler.runAfter(
          Duration.zero,
          refs.internal.maintenance.cleanupOrphanedStreamDeltas,
          {
            ...(retentionMs !== undefined ? { retentionMs } : {}),
            batchSize: budget,
          },
        );
      }

      return { deletedCount: orphaned.length, hasMore };
    }),
);

/**
 * Purges strictly empty zero-message ghost/draft conversations (`lastEventSeq === 0`,
 * blank title, not a coordinator or spawned project_thread, no active turn, unpinned,
 * and verified 0 turns & 0 turnEvents). Safe & idempotent.
 */
const cleanupEmptyDraftConversations = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupEmptyDraftConversations",
  ({ dryRun, minAgeMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const isDryRun = dryRun === true;
      const ageFloorMs =
        minAgeMs !== undefined && Number.isFinite(minAgeMs) && minAgeMs >= 0
          ? Math.floor(minAgeMs)
          : 0;
      const cutoffMs = Date.now() - ageFloorMs;

      const allConvs = yield* reader
        .table("conversations")
        .index("by_creation_time")
        .collect()
        .pipe(Effect.orDie);

      let deletedCount = 0;
      for (const conv of allConvs) {
        if (conv.lastEventSeq > 0) continue;
        if (conv.title.trim().length > 0) continue;
        if (conv.threadRole !== undefined) continue;
        if (conv.pinned === true) continue;
        if (conv.activeTurnId && conv.activeTurnId.trim().length > 0) continue;
        if (ageFloorMs > 0 && conv.updatedMs > cutoffMs) continue;

        const [firstTurn, firstEvent] = yield* Effect.all([
          reader
            .table("turns")
            .index("by_conv_ordinal", (q) =>
              q.eq("accountId", conv.accountId).eq("conversationId", conv.externalId),
            )
            .first()
            .pipe(Effect.orDie),
          reader
            .table("turnEvents")
            .index("by_conv_seq", (q) =>
              q.eq("accountId", conv.accountId).eq("conversationId", conv.externalId),
            )
            .first()
            .pipe(Effect.orDie),
        ]);
        if (Option.isSome(firstTurn) || Option.isSome(firstEvent)) continue;

        deletedCount += 1;
        if (!isDryRun) {
          yield* writer.table("conversations").delete(conv._id).pipe(Effect.orDie);
        }
      }

      return { deletedCount, hasMore: false };
    }),
);

const cleanupExpiredWebhookState = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupExpiredWebhookState",
  ({ batchSize, prRetentionMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;

      const budget = clampBatch(batchSize);
      const nowMs = Date.now();
      const retentionMs =
        prRetentionMs !== undefined &&
        Number.isFinite(prRetentionMs) &&
        prRetentionMs >= 0
          ? Math.floor(prRetentionMs)
          : PR_FIX_ITERATION_RETENTION_MS;

      const expiredDeliveries = yield* reader
        .table("webhookDeliveries")
        .index("by_expiresAt", (q) => q.lt("expiresAtMs", nowMs), "asc")
        .take(budget)
        .pipe(Effect.orDie);

      for (const doc of expiredDeliveries) {
        yield* writer.table("webhookDeliveries").delete(doc._id);
      }

      const deletedDeliveries = expiredDeliveries.length;
      const remaining = budget - deletedDeliveries;
      let deletedIterations = 0;

      if (remaining > 0) {
        const staleIterations = yield* reader
          .table("prFixIterations")
          .index("by_updated", (q) => q.lt("updatedMs", nowMs - retentionMs), "asc")
          .take(remaining)
          .pipe(Effect.orDie);

        for (const doc of staleIterations) {
          yield* writer.table("prFixIterations").delete(doc._id);
        }
        deletedIterations = staleIterations.length;
      }

      const deletedCount = deletedDeliveries + deletedIterations;
      const hasMore =
        deletedDeliveries >= budget ||
        (remaining > 0 && deletedIterations >= remaining);

      if (hasMore) {
        yield* scheduler.runAfter(
          Duration.zero,
          refs.internal.maintenance.cleanupExpiredWebhookState,
          {
            ...(prRetentionMs !== undefined ? { prRetentionMs: retentionMs } : {}),
            batchSize: budget,
          },
        );
      }

      return {
        deletedCount,
        deletedDeliveries,
        deletedIterations,
        hasMore,
      };
    }),
);

/**
 * Prunes ONLY expired `kind === "pkce_state"` rows from `mcpCredentials`.
 *
 * CRITICAL invariants:
 * - MUST enforce `.gte("expiresAtMs", 0)` because Convex B-tree indexes order
 *   `undefined < 0` (omitting a lower bound would match non-expiring rows, while
 *   `.gte(..., 0)` excludes `undefined` and still prunes `expiresAtMs === 0`).
 * - MUST NEVER prune `oauth_token`, `client_registration`, or `connector` rows:
 *   expired OAuth access tokens still hold encrypted refresh tokens used for
 *   silent refresh in `McpOAuthClient`.
 */
const cleanupExpiredMcpCredentials = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupExpiredMcpCredentials",
  ({ batchSize, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const scheduler = yield* Scheduler;

      const budget = clampBatch(batchSize);
      const cutoffMs =
        nowMs !== undefined && Number.isFinite(nowMs)
          ? Math.floor(nowMs)
          : Date.now();

      if (cutoffMs <= 0) {
        return { deletedCount: 0, hasMore: false };
      }

      const expired = yield* reader
        .table("mcpCredentials")
        .index(
          "by_kind_expiresAt",
          (q) =>
            q
              .eq("kind", "pkce_state")
              .gte("expiresAtMs", 0)
              .lt("expiresAtMs", cutoffMs),
          "asc",
        )
        .take(budget)
        .pipe(Effect.orDie);

      let deletedCount = 0;
      for (const doc of expired) {
        if (
          doc.kind !== "pkce_state" ||
          doc.expiresAtMs === undefined ||
          doc.expiresAtMs < 0 ||
          doc.expiresAtMs >= cutoffMs
        ) {
          continue;
        }
        yield* writer.table("mcpCredentials").delete(doc._id);
        deletedCount += 1;
      }

      const hasMore = expired.length >= budget;
      if (hasMore) {
        yield* scheduler.runAfter(
          Duration.zero,
          refs.internal.maintenance.cleanupExpiredMcpCredentials,
          {
            ...(nowMs !== undefined ? { nowMs: cutoffMs } : {}),
            batchSize: budget,
          },
        );
      }

      return { deletedCount, hasMore };
    }),
);

export default GroupImpl.make(schema, maintenanceSpec).pipe(
  Layer.provide(cleanupExpiredSyncOperations),
  Layer.provide(cleanupStaleRevokedSessions),
  Layer.provide(cleanupOrphanedStreamDeltas),
  Layer.provide(cleanupEmptyDraftConversations),
  Layer.provide(cleanupExpiredWebhookState),
  Layer.provide(cleanupExpiredMcpCredentials),
  GroupImpl.finalize,
);
