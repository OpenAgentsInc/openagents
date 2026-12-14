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
  computeMemoryEventDigest,
  makeMemoryFactId,
  MEMORY_GENESIS_DIGEST,
} from "./shared/memory";
import {
  MAINTENANCE_DELETE_BATCH_SIZE,
  ORPHAN_STREAM_DELTA_RETENTION_MS,
  PR_FIX_ITERATION_RETENTION_MS,
  REVOKED_SESSION_RETENTION_MS,
  SYNC_OP_RETENTION_MS,
} from "./shared/schemas";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BUILTIN_ENV_IDS = new Set(["env_openagents_default", "env_empty"]);

const isUuid = (value: string | undefined): boolean =>
  typeof value === "string" && UUID_RE.test(value.trim());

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

const migrateUserFacingIdsToUuids = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "migrateUserFacingIdsToUuids",
  ({ dryRun }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const isDryRun = dryRun === true;

      const [
        teams,
        teamMembers,
        teamInvitations,
        environments,
        projects,
        conversations,
        pullRequests,
        libraryItems,
        routines,
        routineRuns,
        connectors,
        projectActivity,
        memoryFacts,
        memoryEvents,
      ] = yield* Effect.all([
        reader.table("teams").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("teamMembers").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("teamInvitations").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("environments").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("projects").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("conversations").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("projectPullRequests").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("projectLibraryItems").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("projectRoutines").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("routineRuns").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("projectConnectors").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("projectActivity").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("memoryFacts").index("by_creation_time").collect().pipe(Effect.orDie),
        reader.table("memoryEvents").index("by_creation_time").collect().pipe(Effect.orDie),
      ]);

      const teamMap = new Map<string, string>();
      const envMap = new Map<string, string>();
      const projectMap = new Map<string, string>();
      const convMap = new Map<string, string>();
      const routineMap = new Map<string, string>();

      const teamRewrites: Array<{ oldId: string; newId: string; label: string }> = [];
      const projectRewrites: Array<{ oldId: string; newId: string; label: string }> = [];
      const conversationRewrites: Array<{ oldId: string; newId: string; label: string }> = [];

      // 1. Plan canonical UUID mappings
      for (const team of teams) {
        if (!isUuid(team.teamId)) {
          const nextId = globalThis.crypto.randomUUID();
          teamMap.set(team.teamId, nextId);
          teamRewrites.push({ oldId: team.teamId, newId: nextId, label: team.name });
        }
      }

      for (const env of environments) {
        if (!BUILTIN_ENV_IDS.has(env.envId) && !isUuid(env.envId)) {
          envMap.set(env.envId, globalThis.crypto.randomUUID());
        }
      }

      const projectCoordTargets = new Map<string, string>();
      for (const proj of projects) {
        const nextProjectId = isUuid(proj.projectId)
          ? proj.projectId
          : globalThis.crypto.randomUUID();
        if (nextProjectId !== proj.projectId) {
          projectMap.set(proj.projectId, nextProjectId);
          projectRewrites.push({
            oldId: proj.projectId,
            newId: nextProjectId,
            label: proj.name,
          });
        }
        const existingCoord = proj.coordinatorConversationId?.trim();
        const legacyCoord = `coord_${proj.projectId}`;
        const nextCoordId =
          existingCoord && isUuid(existingCoord)
            ? existingCoord
            : globalThis.crypto.randomUUID();
        projectCoordTargets.set(proj._id, nextCoordId);
        if (existingCoord && existingCoord !== nextCoordId) {
          convMap.set(existingCoord, nextCoordId);
        }
        if (legacyCoord !== nextCoordId) {
          convMap.set(legacyCoord, nextCoordId);
        }
      }

      const convAccountMap = new Map<string, string>();
      const claimedGlobalConvIds = new Set<string>();
      for (const conv of conversations) {
        if (!isUuid(conv.externalId)) {
          const acctKey = `${conv.accountId}\0${conv.externalId}`;
          let mapped = convAccountMap.get(acctKey);
          if (mapped === undefined) {
            const existingGlobal = convMap.get(conv.externalId);
            if (existingGlobal !== undefined && !claimedGlobalConvIds.has(existingGlobal)) {
              mapped = existingGlobal;
            } else {
              mapped = globalThis.crypto.randomUUID();
            }
            claimedGlobalConvIds.add(mapped);
            convAccountMap.set(acctKey, mapped);
            if (!convMap.has(conv.externalId)) {
              convMap.set(conv.externalId, mapped);
            }
          }
          conversationRewrites.push({
            oldId: conv.externalId,
            newId: mapped,
            label: conv.title || conv.threadRole || "conversation",
          });
        }
      }

      for (const rtn of routines) {
        if (!isUuid(rtn.routineId)) {
          routineMap.set(rtn.routineId, globalThis.crypto.randomUUID());
        }
      }

      const mapTeam = (id: string | undefined) =>
        id !== undefined ? (teamMap.get(id) ?? id) : undefined;
      const mapEnv = (id: string | undefined) =>
        id !== undefined ? (envMap.get(id) ?? id) : undefined;
      const mapProject = (id: string | undefined) =>
        id !== undefined ? (projectMap.get(id) ?? id) : undefined;
      const mapConv = (id: string | undefined) =>
        id !== undefined ? (convMap.get(id) ?? id) : undefined;
      const mapRoutine = (id: string | undefined) =>
        id !== undefined ? (routineMap.get(id) ?? id) : undefined;

      // 2. Patch teams & teamMembers & teamInvitations
      let teamsMigrated = 0;
      for (const team of teams) {
        const nextTeamId = mapTeam(team.teamId)!;
        const nextDefaultEnv = team.settings?.defaultEnvironmentId
          ? mapEnv(team.settings.defaultEnvironmentId)
          : undefined;
        const envChanged =
          team.settings?.defaultEnvironmentId !== undefined &&
          nextDefaultEnv !== team.settings.defaultEnvironmentId;
        if (nextTeamId !== team.teamId || envChanged) {
          teamsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("teams")
              .patch(team._id, {
                teamId: nextTeamId,
                ...(envChanged && team.settings !== undefined
                  ? {
                      settings: {
                        ...team.settings,
                        ...(nextDefaultEnv !== undefined
                          ? { defaultEnvironmentId: nextDefaultEnv }
                          : {}),
                      },
                    }
                  : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      let teamMembersUpdated = 0;
      for (const m of teamMembers) {
        const nextTeamId = mapTeam(m.teamId)!;
        if (nextTeamId !== m.teamId) {
          teamMembersUpdated += 1;
          if (!isDryRun) {
            yield* writer
              .table("teamMembers")
              .patch(m._id, { teamId: nextTeamId })
              .pipe(Effect.orDie);
          }
        }
      }

      let teamInvitationsMigrated = 0;
      for (const inv of teamInvitations) {
        const nextInviteId = isUuid(inv.inviteId)
          ? inv.inviteId
          : globalThis.crypto.randomUUID();
        const nextTeamId = mapTeam(inv.teamId)!;
        if (nextInviteId !== inv.inviteId || nextTeamId !== inv.teamId) {
          teamInvitationsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("teamInvitations")
              .patch(inv._id, { inviteId: nextInviteId, teamId: nextTeamId })
              .pipe(Effect.orDie);
          }
        }
      }

      // 3. Patch environments
      let environmentsMigrated = 0;
      for (const env of environments) {
        const nextEnvId = mapEnv(env.envId)!;
        const nextTeamId = mapTeam(env.teamId);
        if (nextEnvId !== env.envId || nextTeamId !== env.teamId) {
          environmentsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("environments")
              .patch(env._id, {
                envId: nextEnvId,
                ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      // 4. Patch projects
      let projectsMigrated = 0;
      for (const proj of projects) {
        const nextProjectId = mapProject(proj.projectId)!;
        const nextTeamId = mapTeam(proj.teamId);
        const nextCoordId = projectCoordTargets.get(proj._id)!;
        const nextDefaultEnv = mapEnv(proj.defaultEnvironmentId);
        if (
          nextProjectId !== proj.projectId ||
          nextTeamId !== proj.teamId ||
          nextCoordId !== proj.coordinatorConversationId ||
          nextDefaultEnv !== proj.defaultEnvironmentId
        ) {
          projectsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("projects")
              .patch(proj._id, {
                projectId: nextProjectId,
                ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
                coordinatorConversationId: nextCoordId,
                ...(nextDefaultEnv !== undefined
                  ? { defaultEnvironmentId: nextDefaultEnv }
                  : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      // 5. Patch conversations + indexed turns/turnEvents/streamDeltas ONLY for remapped conversations
      let conversationsMigrated = 0;
      let turnsUpdated = 0;
      let turnEventsUpdated = 0;
      let streamDeltasUpdated = 0;
      const rewrittenConvAccounts = new Set<string>();

      for (const conv of conversations) {
        const nextExternalId =
          convAccountMap.get(`${conv.accountId}\0${conv.externalId}`) ??
          mapConv(conv.externalId)!;
        const nextTeamId = mapTeam(conv.teamId);
        const nextProjectId = mapProject(conv.projectId);
        const nextParentCoordId = mapConv(conv.parentCoordinatorId);
        if (
          nextExternalId !== conv.externalId ||
          nextTeamId !== conv.teamId ||
          nextProjectId !== conv.projectId ||
          nextParentCoordId !== conv.parentCoordinatorId
        ) {
          conversationsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("conversations")
              .patch(conv._id, {
                externalId: nextExternalId,
                ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
                ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
                ...(nextParentCoordId !== undefined
                  ? { parentCoordinatorId: nextParentCoordId }
                  : {}),
              })
              .pipe(Effect.orDie);
          }
        }

        if (nextExternalId !== conv.externalId) {
          const acctKey = `${conv.accountId}\0${conv.externalId}`;
          if (!rewrittenConvAccounts.has(acctKey)) {
            rewrittenConvAccounts.add(acctKey);
            const [convTurns, convEvents, convDeltas] = yield* Effect.all([
              reader
                .table("turns")
                .index("by_conv_ordinal", (q) =>
                  q.eq("accountId", conv.accountId).eq("conversationId", conv.externalId),
                )
                .collect()
                .pipe(Effect.orDie),
              reader
                .table("turnEvents")
                .index("by_conv_seq", (q) =>
                  q.eq("accountId", conv.accountId).eq("conversationId", conv.externalId),
                )
                .collect()
                .pipe(Effect.orDie),
              reader
                .table("streamDeltas")
                .index("by_conv", (q) =>
                  q.eq("accountId", conv.accountId).eq("conversationId", conv.externalId),
                )
                .collect()
                .pipe(Effect.orDie),
            ]);
            for (const t of convTurns) {
              turnsUpdated += 1;
              if (!isDryRun) {
                yield* writer
                  .table("turns")
                  .patch(t._id, { conversationId: nextExternalId })
                  .pipe(Effect.orDie);
              }
            }
            for (const ev of convEvents) {
              turnEventsUpdated += 1;
              if (!isDryRun) {
                yield* writer
                  .table("turnEvents")
                  .patch(ev._id, { conversationId: nextExternalId })
                  .pipe(Effect.orDie);
              }
            }
            for (const d of convDeltas) {
              streamDeltasUpdated += 1;
              if (!isDryRun) {
                yield* writer
                  .table("streamDeltas")
                  .patch(d._id, { conversationId: nextExternalId })
                  .pipe(Effect.orDie);
              }
            }
          }
        }
      }

      // 6. Patch projectPullRequests, projectLibraryItems, projectRoutines, routineRuns, projectConnectors, projectActivity
      let pullRequestsMigrated = 0;
      for (const pr of pullRequests) {
        const nextPrId = isUuid(pr.prId) ? pr.prId : globalThis.crypto.randomUUID();
        const nextProjectId = mapProject(pr.projectId)!;
        const nextConvId = mapConv(pr.conversationId)!;
        if (
          nextPrId !== pr.prId ||
          nextProjectId !== pr.projectId ||
          nextConvId !== pr.conversationId
        ) {
          pullRequestsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("projectPullRequests")
              .patch(pr._id, {
                prId: nextPrId,
                projectId: nextProjectId,
                conversationId: nextConvId,
              })
              .pipe(Effect.orDie);
          }
        }
      }

      let libraryItemsMigrated = 0;
      for (const item of libraryItems) {
        const nextItemId = isUuid(item.itemId)
          ? item.itemId
          : globalThis.crypto.randomUUID();
        const nextProjectId = mapProject(item.projectId)!;
        const nextSourceConvId = mapConv(item.sourceConversationId);
        let commentsChanged = false;
        const nextComments = item.comments.map((c) => {
          if (isUuid(c.id)) return c;
          commentsChanged = true;
          return { ...c, id: globalThis.crypto.randomUUID() };
        });
        if (
          nextItemId !== item.itemId ||
          nextProjectId !== item.projectId ||
          nextSourceConvId !== item.sourceConversationId ||
          commentsChanged
        ) {
          libraryItemsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("projectLibraryItems")
              .patch(item._id, {
                itemId: nextItemId,
                projectId: nextProjectId,
                ...(nextSourceConvId !== undefined
                  ? { sourceConversationId: nextSourceConvId }
                  : {}),
                ...(commentsChanged ? { comments: nextComments } : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      let routinesMigrated = 0;
      for (const rtn of routines) {
        const nextRoutineId = mapRoutine(rtn.routineId)!;
        const nextProjectId = mapProject(rtn.projectId)!;
        const nextLastSpawned = mapConv(rtn.lastSpawnedConversationId);
        if (
          nextRoutineId !== rtn.routineId ||
          nextProjectId !== rtn.projectId ||
          nextLastSpawned !== rtn.lastSpawnedConversationId
        ) {
          routinesMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("projectRoutines")
              .patch(rtn._id, {
                routineId: nextRoutineId,
                projectId: nextProjectId,
                ...(nextLastSpawned !== undefined
                  ? { lastSpawnedConversationId: nextLastSpawned }
                  : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      let routineRunsMigrated = 0;
      for (const run of routineRuns) {
        const nextRunId = isUuid(run.runId) ? run.runId : globalThis.crypto.randomUUID();
        const nextRoutineId = mapRoutine(run.routineId)!;
        const nextProjectId = mapProject(run.projectId)!;
        const nextConvId = mapConv(run.conversationId);
        if (
          nextRunId !== run.runId ||
          nextRoutineId !== run.routineId ||
          nextProjectId !== run.projectId ||
          nextConvId !== run.conversationId
        ) {
          routineRunsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("routineRuns")
              .patch(run._id, {
                runId: nextRunId,
                routineId: nextRoutineId,
                projectId: nextProjectId,
                ...(nextConvId !== undefined ? { conversationId: nextConvId } : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      let connectorsMigrated = 0;
      for (const con of connectors) {
        const nextConnectorId = isUuid(con.connectorId)
          ? con.connectorId
          : globalThis.crypto.randomUUID();
        const nextProjectId = mapProject(con.projectId)!;
        if (nextConnectorId !== con.connectorId || nextProjectId !== con.projectId) {
          connectorsMigrated += 1;
          if (!isDryRun) {
            yield* writer
              .table("projectConnectors")
              .patch(con._id, {
                connectorId: nextConnectorId,
                projectId: nextProjectId,
              })
              .pipe(Effect.orDie);
          }
        }
      }

      let projectActivityUpdated = 0;
      for (const act of projectActivity) {
        const nextProjectId = mapProject(act.projectId)!;
        const nextTeamId = mapTeam(act.teamId);
        if (nextProjectId !== act.projectId || nextTeamId !== act.teamId) {
          projectActivityUpdated += 1;
          if (!isDryRun) {
            yield* writer
              .table("projectActivity")
              .patch(act._id, {
                projectId: nextProjectId,
                ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      // 7. Patch memoryFacts and re-chain memoryEvents when ownerKey/sourceConversationId changes
      const mapOwnerKey = (scope: string, ownerKey: string): string => {
        if (scope === "team") return mapTeam(ownerKey) ?? ownerKey;
        if (scope === "project") return mapProject(ownerKey) ?? ownerKey;
        if (scope === "session") return mapConv(ownerKey) ?? ownerKey;
        return ownerKey;
      };

      let memoryFactsUpdated = 0;
      for (const fact of memoryFacts) {
        const nextOwnerKey = mapOwnerKey(fact.scope, fact.ownerKey);
        const nextSourceConvId = mapConv(fact.sourceConversationId);
        if (
          nextOwnerKey !== fact.ownerKey ||
          nextSourceConvId !== fact.sourceConversationId
        ) {
          memoryFactsUpdated += 1;
          if (!isDryRun) {
            const nextFactId =
              nextOwnerKey !== fact.ownerKey
                ? makeMemoryFactId({
                    accountId: fact.accountId,
                    scope: fact.scope,
                    ownerKey: nextOwnerKey,
                    key: fact.key,
                    version: fact.version,
                    eventSeq: fact.eventSeq,
                  })
                : fact.factId;
            yield* writer
              .table("memoryFacts")
              .patch(fact._id, {
                factId: nextFactId,
                ownerKey: nextOwnerKey,
                ...(nextSourceConvId !== undefined
                  ? { sourceConversationId: nextSourceConvId }
                  : {}),
              })
              .pipe(Effect.orDie);
          }
        }
      }

      // Group memoryEvents by (accountId, scope, ownerKey) to preserve strict cryptographic hash chain
      let memoryEventsUpdated = 0;
      const eventsByChain = new Map<string, Array<(typeof memoryEvents)[number]>>();
      for (const ev of memoryEvents) {
        const chainKey = `${ev.accountId}\0${ev.scope}\0${ev.ownerKey}`;
        const list = eventsByChain.get(chainKey) ?? [];
        list.push(ev);
        eventsByChain.set(chainKey, list);
      }
      for (const chain of eventsByChain.values()) {
        chain.sort((a, b) => a.sequence - b.sequence);
        const first = chain[0]!;
        const nextOwnerKey = mapOwnerKey(first.scope, first.ownerKey);
        const ownerChanged = nextOwnerKey !== first.ownerKey;
        const anyConvChanged = chain.some(
          (ev) => mapConv(ev.sourceConversationId) !== ev.sourceConversationId,
        );
        if (!ownerChanged && !anyConvChanged) continue;

        let previousDigest = MEMORY_GENESIS_DIGEST;
        for (const ev of chain) {
          const nextSourceConvId = mapConv(ev.sourceConversationId);
          const nextDigest = ownerChanged
            ? computeMemoryEventDigest({
                accountId: ev.accountId,
                sequence: ev.sequence,
                op: ev.op,
                scope: ev.scope,
                ownerKey: nextOwnerKey,
                key: ev.key,
                reason: ev.reason,
                sourceKind: ev.sourceKind,
                sourceRef: ev.sourceRef,
                validFromMs: ev.validFromMs,
                validUntilMs: ev.validUntilMs,
                contentDigest: ev.contentDigest,
                previousDigest,
                createdMs: ev.createdMs,
              })
            : ev.digest;
          memoryEventsUpdated += 1;
          if (!isDryRun) {
            yield* writer
              .table("memoryEvents")
              .patch(ev._id, {
                ownerKey: nextOwnerKey,
                ...(nextSourceConvId !== undefined
                  ? { sourceConversationId: nextSourceConvId }
                  : {}),
                ...(ownerChanged
                  ? { previousDigest, digest: nextDigest }
                  : {}),
              })
              .pipe(Effect.orDie);
          }
          previousDigest = nextDigest;
        }
      }

      return {
        dryRun: isDryRun,
        teamsMigrated,
        teamMembersUpdated,
        teamInvitationsMigrated,
        environmentsMigrated,
        projectsMigrated,
        conversationsMigrated,
        turnsUpdated,
        turnEventsUpdated,
        streamDeltasUpdated,
        pullRequestsMigrated,
        libraryItemsMigrated,
        routinesMigrated,
        routineRunsMigrated,
        connectorsMigrated,
        projectActivityUpdated,
        memoryFactsUpdated,
        memoryEventsUpdated,
        teamRewrites,
        projectRewrites,
        conversationRewrites,
      };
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

/**
 * Safely archives duplicate recurring routine-run conversations (keeping only
 * the single newest unarchived run per `(accountId, projectId, title, branchName)`
 * where `branchName` starts with `oa/` and there are >= 2 unarchived runs, or
 * older `sourceDevice === "routine"` runs). Never touches pinned or actively
 * running conversations.
 */
const cleanupDuplicateRoutineConversations = FunctionImpl.make(
  schema,
  maintenanceSpec,
  "cleanupDuplicateRoutineConversations",
  ({ dryRun, archiveAll }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const isDryRun = dryRun === true;
      const shouldArchiveAll = archiveAll === true;
      const now = Date.now();

      const allConvs = yield* reader
        .table("conversations")
        .index("by_creation_time")
        .collect()
        .pipe(Effect.orDie);

      const groups = new Map<string, Array<(typeof allConvs)[number]>>();
      for (const conv of allConvs) {
        if (conv.archived === true) continue;
        const projectId = conv.projectId?.trim() ?? "";
        const branch = conv.branchName?.trim() ?? "";
        const isRoutineTag =
          conv.sourceDevice === "routine" || conv.sourceDevice === "project-routine";
        if (!isRoutineTag && (projectId.length === 0 || !branch.startsWith("oa/"))) {
          continue;
        }
        // Group by plaintext (accountId, projectId, branchName) because `title` is
        // encrypted at rest with a unique nonce per row.
        const key = `${conv.accountId}\0${projectId}\0${branch}`;
        const list = groups.get(key) ?? [];
        list.push(conv);
        groups.set(key, list);
      }

      let archivedCount = 0;
      for (const list of groups.values()) {
        if (!shouldArchiveAll && list.length < 2) continue;
        list.sort((a, b) => b.updatedMs - a.updatedMs);
        const toArchive = shouldArchiveAll ? list : list.slice(1);
        for (const conv of toArchive) {
          if (conv.pinned === true) continue;
          if (conv.activeTurnId && conv.activeTurnId.trim().length > 0) continue;
          if (!isDryRun) {
            yield* writer
              .table("conversations")
              .patch(conv._id, {
                archived: true,
                archivedAtMs: now,
                updatedMs: now,
              })
              .pipe(Effect.orDie);
          }
          archivedCount += 1;
        }
      }

      return { deletedCount: archivedCount, hasMore: false };
    }),
);

export default GroupImpl.make(schema, maintenanceSpec).pipe(
  Layer.provide(cleanupExpiredSyncOperations),
  Layer.provide(cleanupStaleRevokedSessions),
  Layer.provide(cleanupOrphanedStreamDeltas),
  Layer.provide(migrateUserFacingIdsToUuids),
  Layer.provide(cleanupEmptyDraftConversations),
  Layer.provide(cleanupExpiredWebhookState),
  Layer.provide(cleanupExpiredMcpCredentials),
  Layer.provide(cleanupDuplicateRoutineConversations),
  GroupImpl.finalize,
);
