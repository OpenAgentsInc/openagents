import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import projectPrimitivesSpec, {
  PrimitiveAccessDeniedError,
  RevisionConflictError,
} from "./projectPrimitives.spec";

const clampLimit = (limit: number | undefined, fallback = 100, max = 250): number =>
  limit === undefined || !Number.isFinite(limit)
    ? fallback
    : Math.max(1, Math.min(max, Math.floor(limit)));

const ensureCanReadProject = (accountId: string, projectId: string) =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const projectOpt = yield* reader
      .table("projects")
      .index("by_projectId", (q) => q.eq("projectId", projectId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(projectOpt)) {
      return yield* new PrimitiveAccessDeniedError({ reason: "Project not found" });
    }
    const project = projectOpt.value;
    if (project.accountId === accountId || project.visibility === "public") {
      return project;
    }
    if (project.teamId !== undefined) {
      const membership = yield* reader
        .table("teamMembers")
        .index("by_team_account", (q) =>
          q.eq("teamId", project.teamId!).eq("accountId", accountId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(membership)) {
        return project;
      }
    }
    return yield* new PrimitiveAccessDeniedError({ reason: "Access denied" });
  });

const upsertInteractionInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "upsertInteractionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("interactions")
        .index("by_interactionId", (q) => q.eq("interactionId", args.interactionId))
        .first()
        .pipe(Effect.orDie);

      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const doc = {
        interactionId: args.interactionId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        accountId: args.accountId,
        ...(args.recipientAccountId !== undefined
          ? { recipientAccountId: args.recipientAccountId }
          : {}),
        ...(args.recipientRef !== undefined ? { recipientRef: args.recipientRef } : {}),
        targetKind: args.targetKind,
        targetId: args.targetId,
        ...(args.targetSubId !== undefined ? { targetSubId: args.targetSubId } : {}),
        kind: args.kind,
        state: args.state,
        title: args.title,
        prompt: args.prompt,
        choices: args.choices,
        allowFreeform: args.allowFreeform,
        ...(args.draftPayloadJson !== undefined
          ? { draftPayloadJson: args.draftPayloadJson }
          : {}),
        ...(args.contextArtifactId !== undefined
          ? { contextArtifactId: args.contextArtifactId }
          : {}),
        resumeMode: args.resumeMode,
        externalBindings: args.externalBindings,
        ...(args.primaryReplyTokenDigest !== undefined
          ? { primaryReplyTokenDigest: args.primaryReplyTokenDigest }
          : {}),
        ...(Option.isSome(existing) && existing.value.resolutionJson !== undefined
          ? { resolutionJson: existing.value.resolutionJson }
          : {}),
        ...(Option.isSome(existing) && existing.value.resolvedByAccountId !== undefined
          ? { resolvedByAccountId: existing.value.resolvedByAccountId }
          : {}),
        ...(Option.isSome(existing) && existing.value.resolvedByLabel !== undefined
          ? { resolvedByLabel: existing.value.resolvedByLabel }
          : {}),
        ...(args.deadlineMs !== undefined ? { deadlineMs: args.deadlineMs } : {}),
        createdMs,
        updatedMs: args.nowMs,
        ...(Option.isSome(existing) && existing.value.resolvedMs !== undefined
          ? { resolvedMs: existing.value.resolvedMs }
          : {}),
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("interactions")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader.table("interactions").get(existing.value._id).pipe(Effect.orDie);
      }
      const id = yield* writer.table("interactions").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("interactions").get(id).pipe(Effect.orDie);
    }),
);

const resolveInteractionInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "resolveInteractionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("interactions")
        .index("by_interactionId", (q) => q.eq("interactionId", args.interactionId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) {
        return null;
      }
      yield* writer
        .table("interactions")
        .patch(existing.value._id, {
          state: args.state,
          ...(args.resolutionJson !== undefined
            ? { resolutionJson: args.resolutionJson }
            : {}),
          ...(args.resolvedByAccountId !== undefined
            ? { resolvedByAccountId: args.resolvedByAccountId }
            : {}),
          ...(args.resolvedByLabel !== undefined
            ? { resolvedByLabel: args.resolvedByLabel }
            : {}),
          updatedMs: args.nowMs,
          resolvedMs: args.nowMs,
        })
        .pipe(Effect.orDie);
      return yield* reader.table("interactions").get(existing.value._id).pipe(Effect.orDie);
    }),
);

const getInteractionByReplyTokenInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "getInteractionByReplyTokenInternal",
  ({ replyTokenDigest }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("interactions")
        .index("by_replyTokenDigest", (q) =>
          q.eq("primaryReplyTokenDigest", replyTokenDigest),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const listProjectInteractions = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listProjectInteractions",
  ({ projectId, state, limit }) =>
    Effect.gen(function* () {
      const current = yield* CurrentAccount;
      yield* ensureCanReadProject(current.accountId, projectId);
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit);
      if (state !== undefined) {
        return yield* reader
          .table("interactions")
          .index(
            "by_project_state",
            (q) => q.eq("projectId", projectId).eq("state", state),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie);
      }
      return yield* reader
        .table("interactions")
        .index("by_project_state", (q) => q.eq("projectId", projectId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const listAttentionInbox = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listAttentionInbox",
  ({ state, limit }) =>
    Effect.gen(function* () {
      const current = yield* CurrentAccount;
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit);
      const targetState = state ?? "open";
      const [owned, assigned] = yield* Effect.all([
        reader
          .table("interactions")
          .index(
            "by_account_state",
            (q) => q.eq("accountId", current.accountId).eq("state", targetState),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie),
        reader
          .table("interactions")
          .index(
            "by_recipient_state",
            (q) =>
              q
                .eq("recipientAccountId", current.accountId)
                .eq("state", targetState),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie),
      ]);
      const seen = new Set<string>();
      const merged = [...owned, ...assigned]
        .filter((row) => {
          if (seen.has(row.interactionId)) return false;
          seen.add(row.interactionId);
          return true;
        })
        .sort((a, b) => b.updatedMs - a.updatedMs);
      return merged.slice(0, cap);
    }),
);

const upsertWorkItemInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "upsertWorkItemInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workItems")
        .index("by_workItemId", (q) => q.eq("workItemId", args.workItemId))
        .first()
        .pipe(Effect.orDie);

      const currentRev = Option.isSome(existing) ? existing.value.revision : 0;
      if (
        args.expectedRevision !== undefined &&
        args.expectedRevision !== currentRev
      ) {
        return yield* new RevisionConflictError({
          resourceId: args.workItemId,
          expectedRevision: args.expectedRevision,
          currentRevision: currentRev,
        });
      }

      const nextRevision = currentRev + 1;
      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const createdByAccountId = Option.isSome(existing)
        ? existing.value.createdByAccountId
        : args.actorAccountId;

      const doc = {
        workItemId: args.workItemId,
        projectId: args.projectId,
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        revision: nextRevision,
        kind: args.kind,
        title: args.title,
        body: args.body,
        ...(args.accountableAccountId !== undefined
          ? { accountableAccountId: args.accountableAccountId }
          : {}),
        state: args.state,
        ...(args.disposition !== undefined ? { disposition: args.disposition } : {}),
        ...(args.frame !== undefined ? { frame: args.frame } : {}),
        ...(args.acceptance !== undefined ? { acceptance: args.acceptance } : {}),
        relations: args.relations,
        resources: args.resources,
        labels: args.labels,
        ...(args.dueAtMs !== undefined ? { dueAtMs: args.dueAtMs } : {}),
        ...(args.timeboxEstimateDays !== undefined
          ? { timeboxEstimateDays: args.timeboxEstimateDays }
          : {}),
        ...(args.externalSource !== undefined
          ? { externalSource: args.externalSource }
          : {}),
        createdByAccountId,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("workItems")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader.table("workItems").get(existing.value._id).pipe(Effect.orDie);
      }
      const id = yield* writer.table("workItems").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("workItems").get(id).pipe(Effect.orDie);
    }),
);

const listProjectWorkItems = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listProjectWorkItems",
  ({ projectId, kind, state, disposition, limit }) =>
    Effect.gen(function* () {
      const current = yield* CurrentAccount;
      yield* ensureCanReadProject(current.accountId, projectId);
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit);

      if (disposition !== undefined) {
        const rows = yield* reader
          .table("workItems")
          .index(
            "by_project_disposition",
            (q) => q.eq("projectId", projectId).eq("disposition", disposition),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie);
        return rows.filter(
          (r) =>
            (kind === undefined || r.kind === kind) &&
            (state === undefined || r.state === state),
        );
      }
      if (kind !== undefined && state !== undefined) {
        return yield* reader
          .table("workItems")
          .index(
            "by_project_kind_state",
            (q) =>
              q.eq("projectId", projectId).eq("kind", kind).eq("state", state),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie);
      }
      if (kind !== undefined) {
        return yield* reader
          .table("workItems")
          .index(
            "by_project_kind_state",
            (q) => q.eq("projectId", projectId).eq("kind", kind),
            "desc",
          )
          .take(cap)
          .pipe(Effect.orDie);
      }
      const rows = yield* reader
        .table("workItems")
        .index("by_project_updated", (q) => q.eq("projectId", projectId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
      return state === undefined ? rows : rows.filter((r) => r.state === state);
    }),
);

const appendLibraryRevisionInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "appendLibraryRevisionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existingItem = yield* reader
        .table("projectLibraryItems")
        .index("by_itemId", (q) => q.eq("itemId", args.itemId))
        .first()
        .pipe(Effect.orDie);

      const currentRev = Option.isSome(existingItem)
        ? (existingItem.value.revision ?? 1)
        : 0;
      if (
        args.expectedRevision !== undefined &&
        args.expectedRevision !== currentRev
      ) {
        return yield* new RevisionConflictError({
          resourceId: args.itemId,
          expectedRevision: args.expectedRevision,
          currentRevision: currentRev,
        });
      }

      const nextRevision = currentRev + 1;
      if (Option.isSome(existingItem)) {
        yield* writer
          .table("projectLibraryItems")
          .patch(existingItem.value._id, {
            title: args.title,
            mimeType: args.mimeType,
            content: args.content,
            summary: args.summary,
            revision: nextRevision,
            byteLength: args.byteLength,
            ...(args.storageId !== undefined ? { storageId: args.storageId } : {}),
            ...(args.mcpAppMetaJson !== undefined
              ? { mcpAppMetaJson: args.mcpAppMetaJson }
              : {}),
            ...(args.sourceConversationId !== undefined
              ? { sourceConversationId: args.sourceConversationId }
              : {}),
            ...(args.sourceTurnId !== undefined
              ? { sourceTurnId: args.sourceTurnId }
              : {}),
            ...(args.sourceWorkflowRunId !== undefined
              ? { sourceWorkflowRunId: args.sourceWorkflowRunId }
              : {}),
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
      } else {
        yield* writer
          .table("projectLibraryItems")
          .insert({
            itemId: args.itemId,
            projectId: args.projectId,
            kind: "artifact",
            folder: "/",
            title: args.title,
            mimeType: args.mimeType,
            content: args.content,
            summary: args.summary,
            revision: nextRevision,
            byteLength: args.byteLength,
            ...(args.storageId !== undefined ? { storageId: args.storageId } : {}),
            ...(args.mcpAppMetaJson !== undefined
              ? { mcpAppMetaJson: args.mcpAppMetaJson }
              : {}),
            ...(args.sourceConversationId !== undefined
              ? { sourceConversationId: args.sourceConversationId }
              : {}),
            ...(args.sourceTurnId !== undefined
              ? { sourceTurnId: args.sourceTurnId }
              : {}),
            ...(args.sourceWorkflowRunId !== undefined
              ? { sourceWorkflowRunId: args.sourceWorkflowRunId }
              : {}),
            pinned: false,
            comments: [],
            createdByAccountId: args.actorAccountId,
            createdMs: args.nowMs,
            updatedMs: args.nowMs,
          })
          .pipe(Effect.orDie);
      }

      const revId = yield* writer
        .table("projectLibraryRevisions")
        .insert({
          revisionId: args.revisionId,
          itemId: args.itemId,
          projectId: args.projectId,
          revision: nextRevision,
          title: args.title,
          mimeType: args.mimeType,
          content: args.content,
          ...(args.storageId !== undefined ? { storageId: args.storageId } : {}),
          sha256: args.sha256,
          byteLength: args.byteLength,
          ...(args.mcpAppMetaJson !== undefined
            ? { mcpAppMetaJson: args.mcpAppMetaJson }
            : {}),
          ...(args.bridgeActionSummary !== undefined
            ? { bridgeActionSummary: args.bridgeActionSummary }
            : {}),
          ...(args.sourceConversationId !== undefined
            ? { sourceConversationId: args.sourceConversationId }
            : {}),
          ...(args.sourceTurnId !== undefined
            ? { sourceTurnId: args.sourceTurnId }
            : {}),
          ...(args.sourceWorkflowRunId !== undefined
            ? { sourceWorkflowRunId: args.sourceWorkflowRunId }
            : {}),
          createdByAccountId: args.actorAccountId,
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("projectLibraryRevisions")
        .get(revId)
        .pipe(Effect.orDie);
    }),
);

const listLibraryRevisions = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listLibraryRevisions",
  ({ projectId, itemId, limit }) =>
    Effect.gen(function* () {
      const current = yield* CurrentAccount;
      yield* ensureCanReadProject(current.accountId, projectId);
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit, 50, 200);
      return yield* reader
        .table("projectLibraryRevisions")
        .index("by_item_revision", (q) => q.eq("itemId", itemId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const listWorkItemsByProjectInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listWorkItemsByProjectInternal",
  ({ projectId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit, 150, 250);
      return yield* reader
        .table("workItems")
        .index("by_project_updated", (q) => q.eq("projectId", projectId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const listLibraryRevisionsInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listLibraryRevisionsInternal",
  ({ itemId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit, 50, 200);
      return yield* reader
        .table("projectLibraryRevisions")
        .index("by_item_revision", (q) => q.eq("itemId", itemId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const upsertAttentionRoutingRuleInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "upsertAttentionRoutingRuleInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("attentionRoutingRules")
        .index("by_ruleId", (q) => q.eq("ruleId", args.ruleId))
        .first()
        .pipe(Effect.orDie);

      const createdMs = Option.isSome(existing) ? existing.value.createdMs : args.nowMs;
      const doc = {
        ruleId: args.ruleId,
        accountId: args.accountId,
        senderPattern: args.senderPattern,
        ...(args.subjectContains !== undefined
          ? { subjectContains: args.subjectContains }
          : {}),
        targetProjectId: args.targetProjectId,
        ...(args.targetConversationId !== undefined
          ? { targetConversationId: args.targetConversationId }
          : {}),
        autoInject: args.autoInject,
        enabled: args.enabled,
        hitCount: args.hitCount,
        createdMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("attentionRoutingRules")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("attentionRoutingRules")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer
        .table("attentionRoutingRules")
        .insert(doc)
        .pipe(Effect.orDie);
      return yield* reader.table("attentionRoutingRules").get(id).pipe(Effect.orDie);
    }),
);

const listAttentionRoutingRulesInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "listAttentionRoutingRulesInternal",
  ({ accountId, limit }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const cap = clampLimit(limit, 100, 250);
      return yield* reader
        .table("attentionRoutingRules")
        .index("by_account_updated", (q) => q.eq("accountId", accountId), "desc")
        .take(cap)
        .pipe(Effect.orDie);
    }),
);

const deleteAttentionRoutingRuleInternal = FunctionImpl.make(
  schema,
  projectPrimitivesSpec,
  "deleteAttentionRoutingRuleInternal",
  ({ accountId, ruleId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("attentionRoutingRules")
        .index("by_ruleId", (q) => q.eq("ruleId", ruleId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing) || existing.value.accountId !== accountId) {
        return false;
      }
      yield* writer.table("attentionRoutingRules").delete(existing.value._id).pipe(Effect.orDie);
      return true;
    }),
);

export default GroupImpl.make(schema, projectPrimitivesSpec).pipe(
  Layer.provide(upsertInteractionInternal),
  Layer.provide(resolveInteractionInternal),
  Layer.provide(getInteractionByReplyTokenInternal),
  Layer.provide(listProjectInteractions),
  Layer.provide(listAttentionInbox),
  Layer.provide(upsertWorkItemInternal),
  Layer.provide(listProjectWorkItems),
  Layer.provide(appendLibraryRevisionInternal),
  Layer.provide(listLibraryRevisions),
  Layer.provide(listWorkItemsByProjectInternal),
  Layer.provide(listLibraryRevisionsInternal),
  Layer.provide(upsertAttentionRoutingRuleInternal),
  Layer.provide(listAttentionRoutingRulesInternal),
  Layer.provide(deleteAttentionRoutingRuleInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
