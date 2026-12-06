import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import type managedSessionEventsTable from "./_generated/tables/managedSessionEvents";
import managedAgentsSpec, { ManagedAgentConflictError } from "./managedAgents.spec";

const ZERO_MANAGED_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  activeDurationMs: 0,
  costUsdMicros: 0,
} as const;

const upsertAgentInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "upsertAgentInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("agents")
        .index("by_agentId", (q) => q.eq("agentId", args.agentId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing) && existing.value.status === "archived") {
        return yield* new ManagedAgentConflictError({ code: "agent_archived" });
      }
      const currentVersion = Option.isSome(existing) ? existing.value.version : 0;
      if (
        args.expectedVersion !== undefined &&
        args.expectedVersion !== currentVersion
      ) {
        return yield* new ManagedAgentConflictError({
          code: "version_conflict",
          currentVersion,
        });
      }

      const nextVersion = currentVersion + 1;
      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const createdByAccountId = Option.isSome(existing)
        ? existing.value.createdByAccountId
        : args.actorAccountId;

      const agentDoc = {
        agentId: args.agentId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        name: args.name,
        ...(args.description !== undefined ? { description: args.description } : {}),
        version: nextVersion,
        model: args.model,
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
        ...(args.inferenceGeo !== undefined
          ? { inferenceGeo: args.inferenceGeo }
          : {}),
        ...(args.system !== undefined ? { system: args.system } : {}),
        toolsJson: args.toolsJson,
        skillsJson: args.skillsJson,
        mcpServersJson: args.mcpServersJson,
        ...(args.multiagentJson !== undefined
          ? { multiagentJson: args.multiagentJson }
          : {}),
        ...(args.autonomyJson !== undefined
          ? { autonomyJson: args.autonomyJson }
          : {}),
        ...(args.forkedFromAgentId !== undefined
          ? { forkedFromAgentId: args.forkedFromAgentId }
          : {}),
        ...(args.forkedFromVersion !== undefined
          ? { forkedFromVersion: args.forkedFromVersion }
          : {}),
        ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        status: "active" as const,
        createdByAccountId,
        createdMs,
        updatedMs: args.nowMs,
      };

      const agentRowId = Option.isSome(existing)
        ? (yield* writer
            .table("agents")
            .replace(existing.value._id, agentDoc)
            .pipe(Effect.orDie),
          existing.value._id)
        : yield* writer.table("agents").insert(agentDoc).pipe(Effect.orDie);

      const versionRowId = yield* writer
        .table("agentVersions")
        .insert({
          agentVersionId: args.agentVersionId,
          agentId: args.agentId,
          version: nextVersion,
          name: args.name,
          ...(args.description !== undefined ? { description: args.description } : {}),
          model: args.model,
          ...(args.effort !== undefined ? { effort: args.effort } : {}),
          ...(args.inferenceGeo !== undefined
            ? { inferenceGeo: args.inferenceGeo }
            : {}),
          ...(args.system !== undefined ? { system: args.system } : {}),
          toolsJson: args.toolsJson,
          skillsJson: args.skillsJson,
          mcpServersJson: args.mcpServersJson,
          ...(args.multiagentJson !== undefined
            ? { multiagentJson: args.multiagentJson }
            : {}),
          ...(args.autonomyJson !== undefined
            ? { autonomyJson: args.autonomyJson }
            : {}),
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
          createdByAccountId: args.actorAccountId,
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const agent = yield* reader.table("agents").get(agentRowId).pipe(Effect.orDie);
      const version = yield* reader
        .table("agentVersions")
        .get(versionRowId)
        .pipe(Effect.orDie);
      return { agent, version };
    }),
);

const archiveAgentInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "archiveAgentInternal",
  ({ agentId, nowMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("agents")
        .index("by_agentId", (q) => q.eq("agentId", agentId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;
      yield* writer
        .table("agents")
        .patch(existing.value._id, {
          status: "archived",
          archivedMs: nowMs,
          updatedMs: nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("agents").get(existing.value._id).pipe(Effect.orDie);
    }),
);

const getAgentInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "getAgentInternal",
  ({ agentId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("agents")
        .index("by_agentId", (q) => q.eq("agentId", agentId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const listAgentsByOwnerInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "listAgentsByOwnerInternal",
  ({ ownerScope, ownerId, includeArchived }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("agents")
        .index(
          "by_owner_updated",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
      return includeArchived ? rows : rows.filter((a) => a.status === "active");
    }),
);

const listAgentVersionsInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "listAgentVersionsInternal",
  ({ agentId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("agentVersions")
        .index("by_agent_version", (q) => q.eq("agentId", agentId), "desc")
        .collect()
        .pipe(Effect.orDie);
    }),
);

const createManagedSessionInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "createManagedSessionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const sessionId = yield* writer
        .table("managedSessions")
        .insert({
          sessionId: args.sessionId,
          ownerScope: args.ownerScope,
          ownerId: args.ownerId,
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.agentId !== undefined ? { agentId: args.agentId } : {}),
          ...(args.agentVersion !== undefined
            ? { agentVersion: args.agentVersion }
            : {}),
          ...(args.agentOverridesJson !== undefined
            ? { agentOverridesJson: args.agentOverridesJson }
            : {}),
          ...(args.environmentId !== undefined
            ? { environmentId: args.environmentId }
            : {}),
          ...(args.desktopHostId !== undefined
            ? { desktopHostId: args.desktopHostId }
            : {}),
          vaultIds: args.vaultIds,
          memoryStoreIds: args.memoryStoreIds,
          primaryThreadId: args.primaryThreadId,
          status: args.initialStatus,
          stopReasonEventIds: [],
          ...(args.budgetUsdMicros !== undefined
            ? { budgetUsdMicros: args.budgetUsdMicros }
            : {}),
          budgetCleared: false,
          usage: ZERO_MANAGED_USAGE,
          ...(args.outcomeSpecJson !== undefined
            ? { outcomeSpecJson: args.outcomeSpecJson }
            : {}),
          ...(args.deploymentRunId !== undefined
            ? { deploymentRunId: args.deploymentRunId }
            : {}),
          lastEventSeq: 0,
          ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
          createdByAccountId: args.actorAccountId,
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const primaryThreadRowId = yield* writer
        .table("managedSessionThreads")
        .insert({
          threadId: args.primaryThreadId,
          sessionId: args.sessionId,
          role: "primary",
          status: args.initialStatus === "running" ? "running" : "idle",
          agentSnapshotJson: args.agentSnapshotJson,
          usage: ZERO_MANAGED_USAGE,
          lastEventSeq: 0,
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const session = yield* reader
        .table("managedSessions")
        .get(sessionId)
        .pipe(Effect.orDie);
      const primaryThread = yield* reader
        .table("managedSessionThreads")
        .get(primaryThreadRowId)
        .pipe(Effect.orDie);
      return { session, primaryThread };
    }),
);

const appendManagedSessionEventsInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "appendManagedSessionEventsInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const sessionOpt = yield* reader
        .table("managedSessions")
        .index("by_sessionId", (q) => q.eq("sessionId", args.sessionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(sessionOpt)) {
        return yield* new ManagedAgentConflictError({ code: "session_not_found" });
      }

      const session = sessionOpt.value;
      let seq = session.lastEventSeq;
      const insertedEvents: Array<typeof managedSessionEventsTable.Doc.Type> = [];

      for (const ev of args.events) {
        seq += 1;
        const rowId = yield* writer
          .table("managedSessionEvents")
          .insert({
            eventId: ev.eventId,
            sessionId: args.sessionId,
            threadId: ev.threadId ?? session.primaryThreadId,
            seq,
            eventType: ev.eventType,
            payloadJson: ev.payloadJson,
            ...(ev.evaluatedPermission !== undefined
              ? { evaluatedPermission: ev.evaluatedPermission }
              : {}),
            ...(ev.evaluationReasonCode !== undefined
              ? { evaluationReasonCode: ev.evaluationReasonCode }
              : {}),
            ...(ev.interactionId !== undefined
              ? { interactionId: ev.interactionId }
              : {}),
            isSettleEvent: ev.isSettleEvent,
            processedAtMs: ev.processedAtMs,
          })
          .pipe(Effect.orDie);
        const inserted = yield* reader
          .table("managedSessionEvents")
          .get(rowId)
          .pipe(Effect.orDie);
        insertedEvents.push(inserted);
      }

      yield* writer
        .table("managedSessions")
        .patch(session._id, {
          lastEventSeq: seq,
          ...(args.nextStatus !== undefined ? { status: args.nextStatus } : {}),
          ...(args.stopReasonType !== undefined
            ? { stopReasonType: args.stopReasonType }
            : {}),
          ...(args.stopReasonEventIds !== undefined
            ? { stopReasonEventIds: args.stopReasonEventIds }
            : {}),
          ...(args.usagePatch !== undefined ? { usage: args.usagePatch } : {}),
          ...(args.nextStatus === "terminated" ? { terminatedMs: args.nowMs } : {}),
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const updatedSession = yield* reader
        .table("managedSessions")
        .get(session._id)
        .pipe(Effect.orDie);
      return { session: updatedSession, insertedEvents };
    }),
);

const upsertManagedSessionThreadInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "upsertManagedSessionThreadInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("managedSessionThreads")
        .index("by_threadId", (q) => q.eq("threadId", args.threadId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("managedSessionThreads")
          .patch(existing.value._id, {
            status: args.status,
            ...(args.stopReasonType !== undefined
              ? { stopReasonType: args.stopReasonType }
              : {}),
            usage: args.usage,
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("managedSessionThreads")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("managedSessionThreads")
        .insert({
          threadId: args.threadId,
          sessionId: args.sessionId,
          ...(args.parentThreadId !== undefined
            ? { parentThreadId: args.parentThreadId }
            : {}),
          ...(args.workflowRunId !== undefined
            ? { workflowRunId: args.workflowRunId }
            : {}),
          role: args.role,
          status: args.status,
          ...(args.stopReasonType !== undefined
            ? { stopReasonType: args.stopReasonType }
            : {}),
          agentSnapshotJson: args.agentSnapshotJson,
          usage: args.usage,
          lastEventSeq: 0,
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("managedSessionThreads").get(id).pipe(Effect.orDie);
    }),
);

const listManagedSessionEventsInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "listManagedSessionEventsInternal",
  ({ sessionId, threadId, afterSeq, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap =
        limit === undefined || !Number.isFinite(limit)
          ? 100
          : Math.max(1, Math.min(500, Math.floor(limit)));
      const minSeq = afterSeq ?? 0;

      if (threadId !== undefined) {
        return yield* reader
          .table("managedSessionEvents")
          .index("by_thread_seq", (q) => q.eq("threadId", threadId).gt("seq", minSeq))
          .take(cap)
          .pipe(Effect.orDie);
      }
      return yield* reader
        .table("managedSessionEvents")
        .index("by_session_seq", (q) => q.eq("sessionId", sessionId).gt("seq", minSeq))
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const upsertManagedSessionResourceInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "upsertManagedSessionResourceInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("managedSessionResources")
        .index("by_resourceId", (q) => q.eq("resourceId", args.resourceId))
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("managedSessionResources")
          .patch(existing.value._id, {
            mountPath: args.mountPath,
            accessMode: args.accessMode,
            ...(args.repoRef !== undefined ? { repoRef: args.repoRef } : {}),
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("managedSessionResources")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("managedSessionResources")
        .insert({
          resourceId: args.resourceId,
          sessionId: args.sessionId,
          kind: args.kind,
          sourceRefId: args.sourceRefId,
          mountPath: args.mountPath,
          accessMode: args.accessMode,
          ...(args.repoRef !== undefined ? { repoRef: args.repoRef } : {}),
          createdMs: args.nowMs,
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("managedSessionResources")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const listManagedSessionResourcesInternal = FunctionImpl.make(
  schema,
  managedAgentsSpec,
  "listManagedSessionResourcesInternal",
  ({ sessionId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("managedSessionResources")
        .index("by_session", (q) => q.eq("sessionId", sessionId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

export default GroupImpl.make(schema, managedAgentsSpec).pipe(
  Layer.provide(upsertAgentInternal),
  Layer.provide(archiveAgentInternal),
  Layer.provide(getAgentInternal),
  Layer.provide(listAgentsByOwnerInternal),
  Layer.provide(listAgentVersionsInternal),
  Layer.provide(createManagedSessionInternal),
  Layer.provide(appendManagedSessionEventsInternal),
  Layer.provide(upsertManagedSessionThreadInternal),
  Layer.provide(listManagedSessionEventsInternal),
  Layer.provide(upsertManagedSessionResourceInternal),
  Layer.provide(listManagedSessionResourcesInternal),
  GroupImpl.finalize,
);
