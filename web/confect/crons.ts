import { CronJob, CronJobs } from "@confect/server";
import * as Cron from "effect/Cron";
import * as Duration from "effect/Duration";
import refs from "./_generated/refs";

export default CronJobs.make()
  .add(
    CronJob.make(
      "cleanup expired sync operations",
      Cron.parseUnsafe("0 3 * * *"),
      refs.internal.maintenance.cleanupExpiredSyncOperations,
      {},
    ),
  )
  .add(
    CronJob.make(
      "cleanup stale revoked sessions",
      Cron.parseUnsafe("15 3 * * *"),
      refs.internal.maintenance.cleanupStaleRevokedSessions,
      {},
    ),
  )
  .add(
    CronJob.make(
      "cleanup orphaned stream deltas",
      Cron.parseUnsafe("30 3 * * *"),
      refs.internal.maintenance.cleanupOrphanedStreamDeltas,
      {},
    ),
  )
  .add(
    CronJob.make(
      "cleanup empty draft conversations",
      Cron.parseUnsafe("45 3 * * *"),
      refs.internal.maintenance.cleanupEmptyDraftConversations,
      { minAgeMs: 30 * 60 * 1000 },
    ),
  )
  .add(
    CronJob.make(
      "cleanup expired pending provider oauth flows",
      Cron.parseUnsafe("55 3 * * *"),
      refs.internal.providerAccounts.cleanupExpiredPendingOAuthInternal,
      {},
    ),
  )
  .add(
    CronJob.make(
      "cleanup expired webhook state",
      Cron.parseUnsafe("0 4 * * *"),
      refs.internal.maintenance.cleanupExpiredWebhookState,
      {},
    ),
  )
  .add(
    CronJob.make(
      "cleanup expired mcp credentials",
      Cron.parseUnsafe("15 4 * * *"),
      refs.internal.maintenance.cleanupExpiredMcpCredentials,
      {},
    ),
  )
  .add(
    CronJob.make(
      "cleanup stale mobile notification dispatches",
      Cron.parseUnsafe("30 4 * * *"),
      refs.internal.notifications.cleanupStaleDispatchesInternal,
      {},
    ),
  )
  .add(
    CronJob.make(
      "dispatch due project routines",
      Duration.minutes(1),
      refs.internal.projectWorkspace.dispatchDueRoutinesInternal,
      {},
    ),
  )
  .add(
    CronJob.make(
      "process autonomous merge queue",
      Duration.minutes(2),
      refs.internal.projectWorkspace.dispatchMergeQueueTickInternal,
      {},
    ),
  )
  .add(
    CronJob.make(
      "auto-settle inactive conversations",
      Cron.parseUnsafe("45 4 * * *"),
      refs.internal.conversations.autoSettleInactiveInternal,
      {},
    ),
  );
