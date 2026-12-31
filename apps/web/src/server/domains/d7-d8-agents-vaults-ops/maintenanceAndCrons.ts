/**
 * Domain D8 Daily Maintenance SQL Jobs & Effuse `Schedule` Cron Registry
 * (`EC-M2d`, `#15134`).
 *
 * Ports all `9` daily maintenance jobs (`03:00–04:50 UTC`) from `apps/web/confect/crons.ts`
 * plus `1` `storage_blobs` expired/orphan GC job (`04:55 UTC`) onto Effuse `Schedule.define`
 * with `.withoutOverlapping()` and `.isolated(true)`.
 *
 * Eliminates the P1 `N+1` full-table scan in `cleanupEmptyDraftConversations` with a single
 * `O(batch)` SQL `DELETE ... WHERE id IN (SELECT c.id ... NOT EXISTS (turns) AND NOT EXISTS (turn_events) LIMIT ?)`.
 */
import {
  type DbError,
  type DefinedSchedule,
  Schedule
} from "@openagentsinc/server-core/server"
import { Clock, Duration, Effect } from "effect"
import { makeProviderAccountsRepo } from "./d7ProviderAccountsRepo.ts"
import { asNum, type EffuseDomainDeps, sqlBool } from "./dbRuntime.ts"

export const DEFAULT_SYNC_OP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_REVOKED_SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_STREAM_DELTA_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const DEFAULT_PR_FIX_ITERATION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_INACTIVE_CONVERSATION_SETTLE_MS = 7 * 24 * 60 * 60 * 1000
export const DEFAULT_ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000
export const DEFAULT_MAINTENANCE_BATCH_SIZE = 500

const clampBatchSize = (raw: number | undefined, fallback = DEFAULT_MAINTENANCE_BATCH_SIZE): number =>
  Math.max(1, Math.min(2_000, Math.trunc(raw ?? fallback)))

export const WEB_MAINTENANCE_CRON_SPECS = [
  {
    name: "cleanup expired sync operations",
    procedure: "maintenance:cleanupExpiredSyncOperations",
    dailyAtUtc: "03:00",
    cron: "0 3 * * *"
  },
  {
    name: "cleanup stale revoked sessions",
    procedure: "maintenance:cleanupStaleRevokedSessions",
    dailyAtUtc: "03:15",
    cron: "15 3 * * *"
  },
  {
    name: "cleanup orphaned stream deltas",
    procedure: "maintenance:cleanupOrphanedStreamDeltas",
    dailyAtUtc: "03:30",
    cron: "30 3 * * *"
  },
  {
    name: "cleanup empty draft conversations",
    procedure: "maintenance:cleanupEmptyDraftConversations",
    dailyAtUtc: "03:45",
    cron: "45 3 * * *"
  },
  {
    name: "cleanup expired pending provider oauth",
    procedure: "providerAccounts:cleanupExpiredPendingOAuth",
    dailyAtUtc: "03:55",
    cron: "55 3 * * *"
  },
  {
    name: "cleanup expired webhook state",
    procedure: "maintenance:cleanupExpiredWebhookState",
    dailyAtUtc: "04:00",
    cron: "0 4 * * *"
  },
  {
    name: "cleanup expired mcp credentials",
    procedure: "maintenance:cleanupExpiredMcpCredentials",
    dailyAtUtc: "04:15",
    cron: "15 4 * * *"
  },
  {
    name: "auto-settle inactive conversations",
    procedure: "maintenance:autoSettleInactiveConversations",
    dailyAtUtc: "04:45",
    cron: "45 4 * * *"
  },
  {
    name: "cleanup expired shared session snapshots",
    procedure: "maintenance:cleanupExpiredSharedSessionSnapshots",
    dailyAtUtc: "04:50",
    cron: "50 4 * * *"
  },
  {
    name: "cleanup expired and orphan storage blobs",
    procedure: "maintenance:cleanupExpiredAndOrphanStorageBlobs",
    dailyAtUtc: "04:55",
    cron: "55 4 * * *"
  }
] as const

export const makeWebMaintenanceProcedures = (deps: EffuseDomainDeps) => {
  const { db, blobRegistry } = deps
  const q = db.quoteIdent
  const providerAccountsRepo = makeProviderAccountsRepo(deps)

  // 1. 03:00 UTC — expired `sync_operations`
  const cleanupExpiredSyncOperations = (input?: {
    readonly nowMs?: number | undefined
    readonly retentionMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deletedCount: number; readonly hasMore: boolean }, DbError> =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const retention = Math.max(60_000, input?.retentionMs ?? DEFAULT_SYNC_OP_RETENTION_MS)
      const cutoffMs = nowMs - retention
      const batchSize = clampBatchSize(input?.batchSize)

      const res = yield* db.exec(
        `DELETE FROM ${q("sync_operations")}
         WHERE ${q("id")} IN (
           SELECT ${q("id")} FROM ${q("sync_operations")}
           WHERE ${q("created_ms")} < ?
           ORDER BY ${q("created_ms")} ASC
           LIMIT ?
         )`,
        [cutoffMs, batchSize],
        { role: "write" }
      )
      return {
        deletedCount: res.rowCount,
        hasMore: res.rowCount >= batchSize
      }
    })

  // 2. 03:15 UTC — stale `revoked_sessions`
  const cleanupStaleRevokedSessions = (input?: {
    readonly nowMs?: number | undefined
    readonly retentionMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deletedCount: number; readonly hasMore: boolean }, DbError> =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const retention = Math.max(60_000, input?.retentionMs ?? DEFAULT_REVOKED_SESSION_RETENTION_MS)
      const cutoffMs = nowMs - retention
      const batchSize = clampBatchSize(input?.batchSize)

      const res = yield* db.exec(
        `DELETE FROM ${q("revoked_sessions")}
         WHERE ${q("id")} IN (
           SELECT ${q("id")} FROM ${q("revoked_sessions")}
           WHERE ${q("revoked_at_ms")} < ?
           ORDER BY ${q("revoked_at_ms")} ASC
           LIMIT ?
         )`,
        [cutoffMs, batchSize],
        { role: "write" }
      )
      return {
        deletedCount: res.rowCount,
        hasMore: res.rowCount >= batchSize
      }
    })

  // 3. 03:30 UTC — orphaned `stream_deltas`
  const cleanupOrphanedStreamDeltas = (input?: {
    readonly nowMs?: number | undefined
    readonly maxAgeMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deletedCount: number; readonly hasMore: boolean }, DbError> =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const maxAge = Math.max(60_000, input?.maxAgeMs ?? DEFAULT_STREAM_DELTA_MAX_AGE_MS)
      const cutoffMs = nowMs - maxAge
      const batchSize = clampBatchSize(input?.batchSize)

      const res = yield* db.exec(
        `DELETE FROM ${q("stream_deltas")}
         WHERE ${q("id")} IN (
           SELECT ${q("id")} FROM ${q("stream_deltas")}
           WHERE ${q("created_ms")} < ?
           ORDER BY ${q("created_ms")} ASC
           LIMIT ?
         )`,
        [cutoffMs, batchSize],
        { role: "write" }
      )
      return {
        deletedCount: res.rowCount,
        hasMore: res.rowCount >= batchSize
      }
    })

  // 4. 03:45 UTC — empty draft `conversations` (`O(batch)` single SQL statement, `0` N+1 queries!)
  const cleanupEmptyDraftConversations = (input?: {
    readonly nowMs?: number | undefined
    readonly minAgeMs?: number | undefined
    readonly batchSize?: number | undefined
    readonly dryRun?: boolean | undefined
  }): Effect.Effect<
    {
      readonly deletedCount: number
      readonly matchedCount: number
      readonly hasMore: boolean
    },
    DbError
  > =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const minAgeMs = Math.max(0, input?.minAgeMs ?? 30 * 60 * 1000)
      const cutoffMs = nowMs - minAgeMs
      const batchSize = clampBatchSize(input?.batchSize, 200)
      const dryRun = input?.dryRun ?? false
      const falseVal = sqlBool(db.dialect, false)

      const candidateSubquery = `
        SELECT c.${q("id")}
        FROM ${q("conversations")} c
        WHERE c.${q("last_event_seq")} = 0
          AND TRIM(c.${q("title")}) = ''
          AND c.${q("thread_role")} IS NULL
          AND c.${q("pinned")} = ?
          AND (c.${q("active_turn_id")} IS NULL OR TRIM(c.${q("active_turn_id")}) = '')
          AND c.${q("updated_ms")} <= ?
          AND NOT EXISTS (
            SELECT 1 FROM ${q("turns")} t
            WHERE t.${q("account_id")} = c.${q("account_id")}
              AND t.${q("conversation_id")} = c.${q("external_id")}
          )
          AND NOT EXISTS (
            SELECT 1 FROM ${q("turn_events")} e
            WHERE e.${q("account_id")} = c.${q("account_id")}
              AND e.${q("conversation_id")} = c.${q("external_id")}
          )
        ORDER BY c.${q("updated_ms")} ASC
        LIMIT ?`

      if (dryRun) {
        const rows = yield* db.query<Record<string, unknown>>(
          `SELECT COUNT(*) AS cnt FROM (${candidateSubquery}) AS matched`,
          [falseVal, cutoffMs, batchSize + 1]
        )
        const total = asNum(rows[0]?.["cnt"], 0)
        const matchedCount = Math.min(batchSize, total)
        return {
          deletedCount: 0,
          matchedCount,
          hasMore: total > batchSize
        }
      }

      const delRes = yield* db.exec(
        `DELETE FROM ${q("conversations")} WHERE ${q("id")} IN (${candidateSubquery})`,
        [falseVal, cutoffMs, batchSize],
        { role: "write" }
      )
      return {
        deletedCount: delRes.rowCount,
        matchedCount: delRes.rowCount,
        hasMore: delRes.rowCount >= batchSize
      }
    })

  // 5. 03:55 UTC — expired `pending_oauth` rows in `provider_account_secrets`
  const cleanupExpiredPendingOAuth = (input?: {
    readonly nowMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deleted: number; readonly hasMore: boolean }, DbError> =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      return yield* providerAccountsRepo
        .cleanupExpiredPendingOAuth({
          nowMs,
          batchSize: input?.batchSize
        })
        .pipe(
          Effect.mapError(
            (err) =>
              ({
                _tag: "DbError",
                code: "query_error",
                dialect: db.dialect,
                message: err.message
              }) as unknown as DbError
          )
        )
    })

  // 6. 04:00 UTC — expired `webhook_deliveries` & >30d `pr_fix_iterations`
  const cleanupExpiredWebhookState = (input?: {
    readonly nowMs?: number | undefined
    readonly prIterationRetentionMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<
    {
      readonly deletedCount: number
      readonly deletedDeliveries: number
      readonly deletedIterations: number
      readonly hasMore: boolean
    },
    DbError
  > =>
    db.transaction(
      Effect.gen(function* () {
        const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
        const prRetention = Math.max(
          60_000,
          input?.prIterationRetentionMs ?? DEFAULT_PR_FIX_ITERATION_RETENTION_MS
        )
        const prCutoffMs = nowMs - prRetention
        const batchSize = clampBatchSize(input?.batchSize)

        const delDeliveries = yield* db.exec(
          `DELETE FROM ${q("webhook_deliveries")}
           WHERE ${q("id")} IN (
             SELECT ${q("id")} FROM ${q("webhook_deliveries")}
             WHERE ${q("expires_at_ms")} < ?
             ORDER BY ${q("expires_at_ms")} ASC
             LIMIT ?
           )`,
          [nowMs, batchSize],
          { role: "write" }
        )

        const deletedDeliveries = delDeliveries.rowCount
        const remainingBudget = Math.max(0, batchSize - deletedDeliveries)
        let deletedIterations = 0

        if (remainingBudget > 0) {
          const delIters = yield* db.exec(
            `DELETE FROM ${q("pr_fix_iterations")}
             WHERE ${q("id")} IN (
               SELECT ${q("id")} FROM ${q("pr_fix_iterations")}
               WHERE ${q("updated_ms")} < ?
               ORDER BY ${q("updated_ms")} ASC
               LIMIT ?
             )`,
            [prCutoffMs, remainingBudget],
            { role: "write" }
          )
          deletedIterations = delIters.rowCount
        }

        const moreDeliveries = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("id")} FROM ${q("webhook_deliveries")} WHERE ${q("expires_at_ms")} < ? LIMIT 1`,
          [nowMs]
        )
        const moreIterations =
          moreDeliveries.length > 0
            ? []
            : yield* db.query<Record<string, unknown>>(
                `SELECT ${q("id")} FROM ${q("pr_fix_iterations")} WHERE ${q("updated_ms")} < ? LIMIT 1`,
                [prCutoffMs]
              )

        const deletedCount = deletedDeliveries + deletedIterations
        const hasMore = moreDeliveries.length > 0 || moreIterations.length > 0

        return {
          deletedCount,
          deletedDeliveries,
          deletedIterations,
          hasMore
        }
      })
    )

  // 7. 04:15 UTC — expired `pkce_state` rows ONLY in `mcp_credentials`
  const cleanupExpiredMcpCredentials = (input?: {
    readonly nowMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deletedCount: number; readonly hasMore: boolean }, DbError> =>
    db.transaction(
      Effect.gen(function* () {
        const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
        const batchSize = clampBatchSize(input?.batchSize)

        const candidates = yield* db.query<Record<string, unknown>>(
          `SELECT ${q("id")} FROM ${q("mcp_credentials")}
           WHERE ${q("kind")} = ?
             AND ${q("expires_at_ms")} IS NOT NULL
             AND ${q("expires_at_ms")} >= 0
             AND ${q("expires_at_ms")} < ?
           ORDER BY ${q("expires_at_ms")} ASC
           LIMIT ?`,
          ["pkce_state", nowMs, batchSize + 1]
        )

        const hasMore = candidates.length > batchSize
        const ids = candidates.slice(0, batchSize).map((r) => String(r["id"]))
        if (ids.length > 0) {
          const placeholders = ids.map(() => "?").join(", ")
          yield* db.exec(
            `DELETE FROM ${q("mcp_credentials")} WHERE ${q("id")} IN (${placeholders})`,
            ids,
            { role: "write" }
          )
        }
        return {
          deletedCount: ids.length,
          hasMore
        }
      })
    )

  // 8. 04:45 UTC — auto-settle inactive conversations (>7d idle, non-archived, non-opted-out, no active turn)
  const autoSettleInactiveConversations = (input?: {
    readonly nowMs?: number | undefined
    readonly thresholdMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly settledCount: number; readonly hasMore: boolean }, DbError> =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const thresholdMs = Math.max(
        60_000,
        input?.thresholdMs ?? DEFAULT_INACTIVE_CONVERSATION_SETTLE_MS
      )
      const cutoffMs = nowMs - thresholdMs
      const batchSize = clampBatchSize(input?.batchSize, 200)
      const falseVal = sqlBool(db.dialect, false)

      const res = yield* db.exec(
        `UPDATE ${q("conversations")}
         SET ${q("settled_at_ms")} = ?, ${q("updated_ms")} = ?
         WHERE ${q("id")} IN (
           SELECT c.${q("id")}
           FROM ${q("conversations")} c
           WHERE c.${q("archived")} = ?
             AND (c.${q("deleting")} IS NULL OR c.${q("deleting")} = ?)
             AND c.${q("settled_at_ms")} IS NULL
             AND (c.${q("auto_settle_opt_out")} IS NULL OR c.${q("auto_settle_opt_out")} = ?)
             AND (c.${q("active_turn_id")} IS NULL OR TRIM(c.${q("active_turn_id")}) = '')
             AND c.${q("updated_ms")} <= ?
             AND NOT EXISTS (
               SELECT 1 FROM ${q("turns")} t
               WHERE t.${q("account_id")} = c.${q("account_id")}
                 AND t.${q("conversation_id")} = c.${q("external_id")}
                 AND t.${q("state")} NOT IN (2, 3, 4)
             )
           ORDER BY c.${q("updated_ms")} ASC
           LIMIT ?
         )`,
        [nowMs, nowMs, falseVal, falseVal, falseVal, cutoffMs, batchSize],
        { role: "write" }
      )

      return {
        settledCount: res.rowCount,
        hasMore: res.rowCount >= batchSize
      }
    })

  // 9. 04:50 UTC — expired `shared_session_snapshots` (+ offloaded blob cleanup)
  const cleanupExpiredSharedSessionSnapshots = (input?: {
    readonly nowMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<{ readonly deletedCount: number; readonly hasMore: boolean }, DbError> =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const batchSize = clampBatchSize(input?.batchSize, 200)

      const expiredRows = yield* db.query<Record<string, unknown>>(
        `SELECT ${q("id")}, ${q("blob_storage_id")}
         FROM ${q("shared_session_snapshots")}
         WHERE ${q("expires_at_ms")} IS NOT NULL
           AND ${q("expires_at_ms")} > 0
           AND ${q("expires_at_ms")} <= ?
         ORDER BY ${q("expires_at_ms")} ASC
         LIMIT ?`,
        [nowMs, batchSize + 1]
      )

      const hasMore = expiredRows.length > batchSize
      const page = expiredRows.slice(0, batchSize)
      if (page.length === 0) {
        return { deletedCount: 0, hasMore: false }
      }

      const ids = page.map((r) => String(r["id"]))
      const placeholders = ids.map(() => "?").join(", ")
      yield* db.exec(
        `DELETE FROM ${q("shared_session_snapshots")} WHERE ${q("id")} IN (${placeholders})`,
        ids,
        { role: "write" }
      )

      if (blobRegistry) {
        for (const r of page) {
          const blobId = r["blob_storage_id"]
          if (typeof blobId === "string" && blobId.length > 0) {
            yield* blobRegistry.deleteBlob(blobId).pipe(Effect.ignore)
          }
        }
      }

      return {
        deletedCount: ids.length,
        hasMore
      }
    })

  // 10. 04:55 UTC — expired & unreferenced orphan `storage_blobs` GC (+ expired `atif_trace_uploads`)
  const cleanupExpiredAndOrphanStorageBlobs = (input?: {
    readonly nowMs?: number | undefined
    readonly orphanGraceMs?: number | undefined
    readonly batchSize?: number | undefined
  }): Effect.Effect<
    {
      readonly deletedExpiredBlobs: number
      readonly deletedOrphanBlobs: number
      readonly deletedExpiredTraceUploads: number
      readonly hasMore: boolean
    },
    DbError
  > =>
    Effect.gen(function* () {
      const nowMs = input?.nowMs ?? (yield* Clock.currentTimeMillis)
      const orphanGraceMs = Math.max(0, input?.orphanGraceMs ?? DEFAULT_ORPHAN_BLOB_GRACE_MS)
      const orphanCutoffMs = nowMs - orphanGraceMs
      const batchSize = clampBatchSize(input?.batchSize, 200)

      // Prune expired staging `atif_trace_uploads` (`ON DELETE CASCADE` cleans `atif_trace_upload_chunks`)
      const uploadDel = yield* db.exec(
        `DELETE FROM ${q("atif_trace_uploads")}
         WHERE ${q("id")} IN (
           SELECT ${q("id")} FROM ${q("atif_trace_uploads")}
           WHERE ${q("expires_ms")} <= ?
           ORDER BY ${q("expires_ms")} ASC
           LIMIT ?
         )`,
        [nowMs, batchSize],
        { role: "write" }
      )

      const expiredBlobRows = yield* db.query<Record<string, unknown>>(
        `SELECT ${q("blob_id")} FROM ${q("storage_blobs")}
         WHERE ${q("expires_at_ms")} IS NOT NULL
           AND ${q("expires_at_ms")} > 0
           AND ${q("expires_at_ms")} <= ?
         ORDER BY ${q("expires_at_ms")} ASC
         LIMIT ?`,
        [nowMs, batchSize + 1]
      )
      const hasMoreExpired = expiredBlobRows.length > batchSize
      const expiredIds = expiredBlobRows.slice(0, batchSize).map((r) => String(r["blob_id"]))

      let deletedExpiredBlobs = 0
      for (const blobId of expiredIds) {
        if (blobRegistry) {
          const ok = yield* blobRegistry
            .deleteBlob(blobId)
            .pipe(Effect.orElseSucceed(() => false))
          if (ok) deletedExpiredBlobs += 1
        } else {
          const r = yield* db.exec(
            `DELETE FROM ${q("storage_blobs")} WHERE ${q("blob_id")} = ?`,
            [blobId],
            { role: "write" }
          )
          deletedExpiredBlobs += r.rowCount
        }
      }

      const remainingBudget = Math.max(0, batchSize - expiredIds.length)
      let deletedOrphanBlobs = 0
      let hasMoreOrphans = false

      if (remainingBudget > 0) {
        const orphanRows = yield* db.query<Record<string, unknown>>(
          `SELECT sb.${q("blob_id")}
           FROM ${q("storage_blobs")} sb
           WHERE sb.${q("created_at_ms")} <= ?
             AND NOT EXISTS (
               SELECT 1 FROM ${q("turn_events")} te WHERE te.${q("blob_storage_id")} = sb.${q("blob_id")}
             )
             AND NOT EXISTS (
               SELECT 1 FROM ${q("turns")} t WHERE t.${q("checkpoint_storage_id")} = sb.${q("blob_id")}
             )
             AND NOT EXISTS (
               SELECT 1 FROM ${q("desktop_execs")} de WHERE de.${q("stdout_storage_id")} = sb.${q("blob_id")}
             )
             AND NOT EXISTS (
               SELECT 1 FROM ${q("shared_session_snapshots")} ss WHERE ss.${q("blob_storage_id")} = sb.${q("blob_id")}
             )
             AND NOT EXISTS (
               SELECT 1 FROM ${q("cloud_mirrored_sessions")} cm WHERE cm.${q("transcript_blob_storage_id")} = sb.${q("blob_id")}
             )
             AND NOT EXISTS (
               SELECT 1 FROM ${q("atif_traces")} at WHERE at.${q("blob_storage_id")} = sb.${q("blob_id")}
             )
           ORDER BY sb.${q("created_at_ms")} ASC
           LIMIT ?`,
          [orphanCutoffMs, remainingBudget + 1]
        )
        hasMoreOrphans = orphanRows.length > remainingBudget
        const orphanIds = orphanRows
          .slice(0, remainingBudget)
          .map((r) => String(r["blob_id"]))

        for (const blobId of orphanIds) {
          if (blobRegistry) {
            const ok = yield* blobRegistry
              .deleteBlob(blobId)
              .pipe(Effect.orElseSucceed(() => false))
            if (ok) deletedOrphanBlobs += 1
          } else {
            const r = yield* db.exec(
              `DELETE FROM ${q("storage_blobs")} WHERE ${q("blob_id")} = ?`,
              [blobId],
              { role: "write" }
            )
            deletedOrphanBlobs += r.rowCount
          }
        }
      }

      return {
        deletedExpiredBlobs,
        deletedOrphanBlobs,
        deletedExpiredTraceUploads: uploadDel.rowCount,
        hasMore: hasMoreExpired || hasMoreOrphans
      }
    })

  return {
    cleanupExpiredSyncOperations,
    cleanupStaleRevokedSessions,
    cleanupOrphanedStreamDeltas,
    cleanupEmptyDraftConversations,
    cleanupExpiredPendingOAuth,
    cleanupExpiredWebhookState,
    cleanupExpiredMcpCredentials,
    autoSettleInactiveConversations,
    cleanupExpiredSharedSessionSnapshots,
    cleanupExpiredAndOrphanStorageBlobs
  }
}

const drainBoundedBatches = <R extends { readonly hasMore: boolean }, E>(
  runOne: () => Effect.Effect<R, E>,
  maxBatches = 20
): Effect.Effect<void, E> =>
  Effect.gen(function* () {
    for (let i = 0; i < maxBatches; i += 1) {
      const res = yield* runOne()
      if (!res.hasMore) break
    }
  })

export interface RegisterWebMaintenanceScheduleOptions {
  readonly lockTtl?: Duration.Input | undefined
  readonly maxBatchesPerTick?: number | undefined
}

/**
 * Registers all `9` daily maintenance jobs (`03:00–04:50 UTC`) from `confect/crons.ts`
 * plus `storage_blobs` expired/orphan GC (`04:55 UTC`) onto Effuse `Schedule.define`
 * with `.withoutOverlapping()` and `.isolated(true)`.
 */
export const registerWebMaintenanceSchedule = (
  deps: EffuseDomainDeps,
  options?: RegisterWebMaintenanceScheduleOptions
): DefinedSchedule => {
  const procs = makeWebMaintenanceProcedures(deps)
  const lockTtl = options?.lockTtl ?? Duration.minutes(15)
  const maxBatches = Math.max(1, Math.min(100, Math.trunc(options?.maxBatchesPerTick ?? 20)))

  return Schedule.define((cron) => {
    cron
      .effect("cleanup expired sync operations", () =>
        drainBoundedBatches(() => procs.cleanupExpiredSyncOperations(), maxBatches)
      )
      .dailyAt("03:00")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup stale revoked sessions", () =>
        drainBoundedBatches(() => procs.cleanupStaleRevokedSessions(), maxBatches)
      )
      .dailyAt("03:15")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup orphaned stream deltas", () =>
        drainBoundedBatches(() => procs.cleanupOrphanedStreamDeltas(), maxBatches)
      )
      .dailyAt("03:30")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup empty draft conversations", () =>
        drainBoundedBatches(
          () => procs.cleanupEmptyDraftConversations({ minAgeMs: 30 * 60 * 1000 }),
          maxBatches
        )
      )
      .dailyAt("03:45")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup expired pending provider oauth", () =>
        drainBoundedBatches(() => procs.cleanupExpiredPendingOAuth(), maxBatches)
      )
      .dailyAt("03:55")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup expired webhook state", () =>
        drainBoundedBatches(() => procs.cleanupExpiredWebhookState(), maxBatches)
      )
      .dailyAt("04:00")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup expired mcp credentials", () =>
        drainBoundedBatches(() => procs.cleanupExpiredMcpCredentials(), maxBatches)
      )
      .dailyAt("04:15")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("auto-settle inactive conversations", () =>
        drainBoundedBatches(() => procs.autoSettleInactiveConversations(), maxBatches)
      )
      .dailyAt("04:45")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup expired shared session snapshots", () =>
        drainBoundedBatches(() => procs.cleanupExpiredSharedSessionSnapshots(), maxBatches)
      )
      .dailyAt("04:50")
      .withoutOverlapping(lockTtl)
      .isolated(true)

    cron
      .effect("cleanup expired and orphan storage blobs", () =>
        drainBoundedBatches(() => procs.cleanupExpiredAndOrphanStorageBlobs(), maxBatches)
      )
      .dailyAt("04:55")
      .withoutOverlapping(lockTtl)
      .isolated(true)
  })
}
