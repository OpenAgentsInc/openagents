import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import workflowsSpec, { type PublicProjectWorkflow } from "./workflows.spec";

const clampLimit = (raw: number | undefined, fallback = 100, max = 500): number =>
  typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? Math.min(max, Math.floor(raw))
    : fallback;

const isProjectReadableByAccount = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const project = yield* reader
      .table("projects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(project)) return false;
    const doc = project.value;
    if (doc.teamId !== undefined && doc.teamId.length > 0) {
      const member = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", doc.teamId!).eq("accountId", accountId),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(member);
    }
    return doc.accountId === accountId;
  });

const toPublicWorkflow = (doc: {
  readonly workflowId: string;
  readonly projectId: string;
  readonly accountId: string;
  readonly teamId?: string | undefined;
  readonly name: string;
  readonly version: number;
  readonly description: string;
  readonly enabled: boolean;
  readonly concurrency?: number | undefined;
  readonly asksJson: string;
  readonly triggersJson: string;
  readonly definitionJson: string;
  readonly createdMs: number;
  readonly updatedMs: number;
}): PublicProjectWorkflow => ({
  workflowId: doc.workflowId,
  projectId: doc.projectId,
  accountId: doc.accountId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  name: doc.name,
  version: doc.version,
  description: doc.description,
  enabled: doc.enabled,
  ...(doc.concurrency !== undefined ? { concurrency: doc.concurrency } : {}),
  asksJson: doc.asksJson,
  triggersJson: doc.triggersJson,
  definitionJson: doc.definitionJson,
  createdMs: doc.createdMs,
  updatedMs: doc.updatedMs,
});

const listProjectWorkflowState = FunctionImpl.make(
  schema,
  workflowsSpec,
  "listProjectWorkflowState",
  ({ projectId, runLimit }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      const allowed = yield* isProjectReadableByAccount(
        account.accountId,
        projectId,
      );
      if (!allowed) return null;

      const reader = yield* DatabaseReader;
      const workflows = yield* reader
        .table("projectWorkflows")
        .index("by_project", (q) => q.eq("projectId", projectId))
        .collect()
        .pipe(Effect.orDie);

      const runs = yield* reader
        .table("workflowRuns")
        .index("by_project_updated", (q) => q.eq("projectId", projectId), "desc")
        .take(clampLimit(runLimit, 100, 250))
        .pipe(Effect.orDie);

      return {
        workflows: workflows.map(toPublicWorkflow),
        runs,
      };
    }),
);

const upsertWorkflowInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "upsertWorkflowInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const existing = yield* reader
        .table("projectWorkflows")
        .index("by_workflowId", (q) => q.eq("workflowId", args.workflowId))
        .first()
        .pipe(Effect.orDie);

      const payload = {
        workflowId: args.workflowId,
        projectId: args.projectId,
        accountId: args.accountId,
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        name: args.name,
        version: args.version,
        description: args.description,
        enabled: args.enabled,
        ...(args.concurrency !== undefined
          ? { concurrency: args.concurrency }
          : {}),
        asksJson: args.asksJson,
        triggersJson: args.triggersJson,
        ...(args.webhookSecretHash !== undefined
          ? { webhookSecretHash: args.webhookSecretHash }
          : {}),
        definitionJson: args.definitionJson,
        createdMs: Option.isSome(existing)
          ? existing.value.createdMs
          : (args.createdMs ?? now),
        updatedMs: args.updatedMs ?? now,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("projectWorkflows")
          .replace(existing.value._id, payload)
          .pipe(Effect.orDie);
        return yield* reader
          .table("projectWorkflows")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("projectWorkflows")
        .insert(payload)
        .pipe(Effect.orDie);
      return yield* reader
        .table("projectWorkflows")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const deleteWorkflowInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "deleteWorkflowInternal",
  ({ projectId, workflowId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("projectWorkflows")
        .index("by_workflowId", (q) => q.eq("workflowId", workflowId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing) || existing.value.projectId !== projectId) {
        return false;
      }
      yield* writer.table("projectWorkflows").delete(existing.value._id);
      return true;
    }),
);

const listWorkflowsInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "listWorkflowsInternal",
  ({ projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("projectWorkflows")
        .index("by_project", (q) => q.eq("projectId", projectId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const getWorkflowInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "getWorkflowInternal",
  ({ workflowId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("projectWorkflows")
        .index("by_workflowId", (q) => q.eq("workflowId", workflowId))
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(found) ? found.value : null;
    }),
);

const upsertRunInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "upsertRunInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workflowRuns")
        .index("by_runId", (q) => q.eq("runId", args.runId))
        .first()
        .pipe(Effect.orDie);

      const record = {
        runId: args.runId,
        workflowId: args.workflowId,
        workflowName: args.workflowName,
        workflowVersion: args.workflowVersion,
        projectId: args.projectId,
        accountId: args.accountId,
        idempotencyKey: args.idempotencyKey,
        ...(args.parentRunId !== undefined
          ? { parentRunId: args.parentRunId }
          : {}),
        title: args.title,
        status: args.status,
        ...(args.detail !== undefined ? { detail: args.detail } : {}),
        tags: [...args.tags],
        ...(args.subjectJson !== undefined
          ? { subjectJson: args.subjectJson }
          : {}),
        payloadJson: args.payloadJson,
        ...(args.resultJson !== undefined
          ? { resultJson: args.resultJson }
          : {}),
        stepsJson: args.stepsJson,
        questionsJson: args.questionsJson,
        journalJson: args.journalJson,
        pauses: args.pauses,
        ...(args.resumesAtMs !== undefined
          ? { resumesAtMs: args.resumesAtMs }
          : {}),
        startedMs: args.startedMs,
        ...(args.endedMs !== undefined ? { endedMs: args.endedMs } : {}),
        updatedMs: args.updatedMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("workflowRuns")
          .replace(existing.value._id, record)
          .pipe(Effect.orDie);
        return yield* reader
          .table("workflowRuns")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("workflowRuns")
        .insert(record)
        .pipe(Effect.orDie);
      return yield* reader
        .table("workflowRuns")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const getRunInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "getRunInternal",
  ({ runId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("workflowRuns")
        .index("by_runId", (q) => q.eq("runId", runId))
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(found) ? found.value : null;
    }),
);

const getRunByIdempotencyInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "getRunByIdempotencyInternal",
  ({ idempotencyKey, workflowId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("workflowRuns")
        .index("by_workflow_idempotency", (q) =>
          q.eq("workflowId", workflowId).eq("idempotencyKey", idempotencyKey),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(found) ? found.value : null;
    }),
);

const listRunsInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "listRunsInternal",
  ({ limit, projectId, status }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const maxRows = clampLimit(limit, 100, 500);
      if (status !== undefined) {
        return yield* reader
          .table("workflowRuns")
          .index(
            "by_project_status",
            (q) => q.eq("projectId", projectId).eq("status", status),
            "desc",
          )
          .take(maxRows)
          .pipe(Effect.orDie);
      }
      return yield* reader
        .table("workflowRuns")
        .index("by_project_updated", (q) => q.eq("projectId", projectId), "desc")
        .take(maxRows)
        .pipe(Effect.orDie);
    }),
);

const kvGetInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "kvGetInternal",
  ({ key, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("workflowKv")
        .index("by_project_key", (q) =>
          q.eq("projectId", projectId).eq("key", key),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.isSome(found) ? found.value : null;
    }),
);

const kvSetInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "kvSetInternal",
  ({ key, projectId, valueJson }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      const existing = yield* reader
        .table("workflowKv")
        .index("by_project_key", (q) =>
          q.eq("projectId", projectId).eq("key", key),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(existing)) {
        yield* writer
          .table("workflowKv")
          .patch(existing.value._id, {
            valueJson,
            version: existing.value.version + 1,
            updatedMs: now,
          })
          .pipe(Effect.orDie);
        return yield* reader
          .table("workflowKv")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }

      const id = yield* writer
        .table("workflowKv")
        .insert({
          projectId,
          key,
          valueJson,
          version: 1,
          updatedMs: now,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("workflowKv")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const kvDeleteInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "kvDeleteInternal",
  ({ key, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workflowKv")
        .index("by_project_key", (q) =>
          q.eq("projectId", projectId).eq("key", key),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return false;
      yield* writer.table("workflowKv").delete(existing.value._id);
      return true;
    }),
);

const kvListInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "kvListInternal",
  ({ prefix, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const all = yield* reader
        .table("workflowKv")
        .index("by_project", (q) => q.eq("projectId", projectId))
        .collect()
        .pipe(Effect.orDie);
      const cleanPrefix = prefix ?? "";
      return all
        .filter((row) =>
          cleanPrefix.length === 0 ? true : row.key.startsWith(cleanPrefix),
        )
        .sort((a, b) => a.key.localeCompare(b.key));
    }),
);

const kvApplyBatchInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "kvApplyBatchInternal",
  ({ ops, projectId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const now = Date.now();
      let applied = 0;

      for (const item of ops) {
        const existing = yield* reader
          .table("workflowKv")
          .index("by_project_key", (q) =>
            q.eq("projectId", projectId).eq("key", item.key),
          )
          .first()
          .pipe(Effect.orDie);

        if (item.op === "delete") {
          if (Option.isSome(existing)) {
            yield* writer.table("workflowKv").delete(existing.value._id);
            applied += 1;
          }
          continue;
        }

        if (Option.isSome(existing)) {
          yield* writer
            .table("workflowKv")
            .patch(existing.value._id, {
              valueJson: item.valueJson,
              version: existing.value.version + 1,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        } else {
          yield* writer
            .table("workflowKv")
            .insert({
              projectId,
              key: item.key,
              valueJson: item.valueJson,
              version: 1,
              updatedMs: now,
            })
            .pipe(Effect.orDie);
        }
        applied += 1;
      }

      return { applied };
    }),
);

const enqueueSignalInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "enqueueSignalInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workflowSignals")
        .index("by_signalId", (q) => q.eq("signalId", args.signalId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(existing)) {
        return existing.value;
      }
      const id = yield* writer
        .table("workflowSignals")
        .insert({
          signalId: args.signalId,
          projectId: args.projectId,
          ...(args.targetRunId !== undefined
            ? { targetRunId: args.targetRunId }
            : {}),
          ...(args.waitName !== undefined ? { waitName: args.waitName } : {}),
          ...(args.workflowName !== undefined
            ? { workflowName: args.workflowName }
            : {}),
          ...(args.channel !== undefined ? { channel: args.channel } : {}),
          payloadJson: args.payloadJson,
          status: args.status ?? "buffered",
          expiresAtMs: args.expiresAtMs,
          createdMs: args.createdMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("workflowSignals")
        .get(id)
        .pipe(Effect.orDie);
    }),
);

const consumeSignalInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "consumeSignalInternal",
  ({ deliveredMs, signalId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workflowSignals")
        .index("by_signalId", (q) => q.eq("signalId", signalId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing) || existing.value.status !== "buffered") {
        return null;
      }
      yield* writer
        .table("workflowSignals")
        .patch(existing.value._id, {
          status: "delivered",
          deliveredMs,
        })
        .pipe(Effect.orDie);
      return yield* reader
        .table("workflowSignals")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const listBufferedSignalsInternal = FunctionImpl.make(
  schema,
  workflowsSpec,
  "listBufferedSignalsInternal",
  ({ channel, nowMs, projectId, targetRunId, waitName, workflowName }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cutoff = nowMs ?? Date.now();
      if (targetRunId !== undefined && waitName !== undefined) {
        const rows = yield* reader
          .table("workflowSignals")
          .index("by_project_run_wait", (q) =>
            q
              .eq("projectId", projectId)
              .eq("targetRunId", targetRunId)
              .eq("waitName", waitName)
              .eq("status", "buffered"),
          )
          .collect()
          .pipe(Effect.orDie);
        return rows
          .filter((r) => r.expiresAtMs > cutoff)
          .sort((a, b) => a.createdMs - b.createdMs);
      }
      if (workflowName !== undefined && channel !== undefined) {
        const rows = yield* reader
          .table("workflowSignals")
          .index("by_project_workflow_channel", (q) =>
            q
              .eq("projectId", projectId)
              .eq("workflowName", workflowName)
              .eq("channel", channel)
              .eq("status", "buffered"),
          )
          .collect()
          .pipe(Effect.orDie);
        return rows
          .filter((r) => r.expiresAtMs > cutoff)
          .sort((a, b) => a.createdMs - b.createdMs);
      }
      return [];
    }),
);

export default GroupImpl.make(schema, workflowsSpec).pipe(
  Layer.provide(RequireAccount),
  Layer.provide(listProjectWorkflowState),
  Layer.provide(upsertWorkflowInternal),
  Layer.provide(deleteWorkflowInternal),
  Layer.provide(listWorkflowsInternal),
  Layer.provide(getWorkflowInternal),
  Layer.provide(upsertRunInternal),
  Layer.provide(getRunInternal),
  Layer.provide(getRunByIdempotencyInternal),
  Layer.provide(listRunsInternal),
  Layer.provide(kvGetInternal),
  Layer.provide(kvSetInternal),
  Layer.provide(kvDeleteInternal),
  Layer.provide(kvListInternal),
  Layer.provide(kvApplyBatchInternal),
  Layer.provide(enqueueSignalInternal),
  Layer.provide(consumeSignalInternal),
  Layer.provide(listBufferedSignalsInternal),
  GroupImpl.finalize,
);
