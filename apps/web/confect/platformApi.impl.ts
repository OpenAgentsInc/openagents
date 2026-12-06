import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import type webhookEndpointsTable from "./_generated/tables/webhookEndpoints";
import platformApiSpec from "./platformApi.spec";

const toPublicWebhookMetadata = (doc: typeof webhookEndpointsTable.Doc.Type) => ({
  webhookEndpointId: doc.webhookEndpointId,
  ownerScope: doc.ownerScope,
  ownerId: doc.ownerId,
  ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  url: doc.url,
  eventTypes: doc.eventTypes,
  secretDigest: doc.secretDigest,
  keyVersion: doc.keyVersion,
  status: doc.status,
  ...(doc.disabledReason !== undefined
    ? { disabledReason: doc.disabledReason }
    : {}),
  createdByAccountId: doc.createdByAccountId,
  createdMs: doc.createdMs,
  updatedMs: doc.updatedMs,
});

const upsertWorkspaceFileInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "upsertWorkspaceFileInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workspaceFiles")
        .index("by_fileId", (q) => q.eq("fileId", args.fileId))
        .first()
        .pipe(Effect.orDie);

      const doc = {
        fileId: args.fileId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        ...(args.scopeSessionId !== undefined
          ? { scopeSessionId: args.scopeSessionId }
          : {}),
        kind: args.kind,
        filename: args.filename,
        mimeType: args.mimeType,
        sizeBytes: args.sizeBytes,
        sha256: args.sha256,
        ...(args.storageId !== undefined ? { storageId: args.storageId } : {}),
        ...(args.extractedText !== undefined
          ? { extractedText: args.extractedText }
          : {}),
        ...(args.tokenCount !== undefined ? { tokenCount: args.tokenCount } : {}),
        ...(args.cmkKeyId !== undefined ? { cmkKeyId: args.cmkKeyId } : {}),
        createdByAccountId: Option.isSome(existing)
          ? existing.value.createdByAccountId
          : args.actorAccountId,
        createdMs: Option.isSome(existing) ? existing.value.createdMs : args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("workspaceFiles")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("workspaceFiles")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("workspaceFiles").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("workspaceFiles").get(id).pipe(Effect.orDie);
    }),
);

const getWorkspaceFileInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "getWorkspaceFileInternal",
  ({ fileId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("workspaceFiles")
        .index("by_fileId", (q) => q.eq("fileId", fileId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(found) || found.value.deletedMs !== undefined) {
        return null;
      }
      return found.value;
    }),
);

const listWorkspaceFilesInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "listWorkspaceFilesInternal",
  ({ ownerScope, ownerId, scopeSessionId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      if (scopeSessionId !== undefined) {
        const sessionRows = yield* reader
          .table("workspaceFiles")
          .index("by_scopeSession", (q) => q.eq("scopeSessionId", scopeSessionId), "desc")
          .collect()
          .pipe(Effect.orDie);
        return sessionRows.filter(
          (r) =>
            r.ownerScope === ownerScope &&
            r.ownerId === ownerId &&
            r.deletedMs === undefined,
        );
      }
      const rows = yield* reader
        .table("workspaceFiles")
        .index(
          "by_owner_created",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
      return rows.filter((r) => r.deletedMs === undefined);
    }),
);

const deleteWorkspaceFileInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "deleteWorkspaceFileInternal",
  ({ fileId, deletedMs }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("workspaceFiles")
        .index("by_fileId", (q) => q.eq("fileId", fileId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(existing)) return null;
      yield* writer
        .table("workspaceFiles")
        .patch(existing.value._id, { deletedMs })
        .pipe(Effect.orDie);
      return yield* reader
        .table("workspaceFiles")
        .get(existing.value._id)
        .pipe(Effect.orDie);
    }),
);

const upsertSkillWithVersionInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "upsertSkillWithVersionInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("skills")
        .index("by_skillId", (q) => q.eq("skillId", args.skillId))
        .first()
        .pipe(Effect.orDie);

      const skillDoc = {
        skillId: args.skillId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        name: args.name,
        displayTitle: args.displayTitle,
        description: args.description,
        latestVersion: args.version,
        ...(args.category !== undefined ? { category: args.category } : {}),
        tags: args.tags,
        withdrawn: false,
        ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        createdByAccountId: Option.isSome(existing)
          ? existing.value.createdByAccountId
          : args.actorAccountId,
        createdMs: Option.isSome(existing) ? existing.value.createdMs : args.nowMs,
        updatedMs: args.nowMs,
      };

      const skillRowId = Option.isSome(existing)
        ? (yield* writer
            .table("skills")
            .replace(existing.value._id, skillDoc)
            .pipe(Effect.orDie),
          existing.value._id)
        : yield* writer.table("skills").insert(skillDoc).pipe(Effect.orDie);

      const verRowId = yield* writer
        .table("skillVersions")
        .insert({
          skillVersionId: args.skillVersionId,
          skillId: args.skillId,
          version: args.version,
          skillMd: args.skillMd,
          filesManifestJson: args.filesManifestJson,
          allowedOperations: args.allowedOperations,
          ...(args.hooksJson !== undefined ? { hooksJson: args.hooksJson } : {}),
          sha256: args.sha256,
          sizeBytes: args.sizeBytes,
          createdByAccountId: args.actorAccountId,
          createdMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const skill = yield* reader.table("skills").get(skillRowId).pipe(Effect.orDie);
      const skillVersion = yield* reader
        .table("skillVersions")
        .get(verRowId)
        .pipe(Effect.orDie);
      return { skill, skillVersion };
    }),
);

const listSkillsByOwnerInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "listSkillsByOwnerInternal",
  ({ ownerScope, ownerId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("skills")
        .index(
          "by_owner_updated",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
      return rows.filter((s) => !s.withdrawn);
    }),
);

const listSkillVersionsInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "listSkillVersionsInternal",
  ({ skillId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("skillVersions")
        .index("by_skill_version", (q) => q.eq("skillId", skillId), "desc")
        .collect()
        .pipe(Effect.orDie);
    }),
);

const createInferenceBatchInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "createInferenceBatchInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      if (args.idempotencyKey !== undefined) {
        const dedup = yield* reader
          .table("inferenceBatches")
          .index("by_account_idempotency", (q) =>
            q
              .eq("accountId", args.accountId)
              .eq("idempotencyKey", args.idempotencyKey!),
          )
          .first()
          .pipe(Effect.orDie);
        if (Option.isSome(dedup)) {
          return dedup.value;
        }
      }

      const batchRowId = yield* writer
        .table("inferenceBatches")
        .insert({
          batchId: args.batchId,
          wireFormat: args.wireFormat,
          accountId: args.accountId,
          ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          ...(args.idempotencyKey !== undefined
            ? { idempotencyKey: args.idempotencyKey }
            : {}),
          status: args.items.length > 0 ? "in_progress" : "ended",
          processingCount: args.items.length,
          succeededCount: 0,
          erroredCount: 0,
          canceledCount: 0,
          expiredCount: 0,
          createdMs: args.createdMs,
          expiresMs: args.expiresMs,
          ...(args.items.length === 0 ? { endedMs: args.createdMs } : {}),
          updatedMs: args.createdMs,
        })
        .pipe(Effect.orDie);

      for (let idx = 0; idx < args.items.length; idx += 1) {
        const item = args.items[idx]!;
        yield* writer
          .table("inferenceBatchItems")
          .insert({
            batchId: args.batchId,
            customId: item.customId,
            itemIndex: idx,
            status: "processing",
            paramsJson: item.paramsJson,
            updatedMs: args.createdMs,
          })
          .pipe(Effect.orDie);
      }

      return yield* reader
        .table("inferenceBatches")
        .get(batchRowId)
        .pipe(Effect.orDie);
    }),
);

const settleInferenceBatchItemInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "settleInferenceBatchItemInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const batchOpt = yield* reader
        .table("inferenceBatches")
        .index("by_batchId", (q) => q.eq("batchId", args.batchId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(batchOpt)) return null;

      const itemOpt = yield* reader
        .table("inferenceBatchItems")
        .index("by_batch_customId", (q) =>
          q.eq("batchId", args.batchId).eq("customId", args.customId),
        )
        .first()
        .pipe(Effect.orDie);
      if (Option.isNone(itemOpt) || itemOpt.value.status !== "processing") {
        return batchOpt.value;
      }

      yield* writer
        .table("inferenceBatchItems")
        .patch(itemOpt.value._id, {
          status: args.status,
          ...(args.responseId !== undefined ? { responseId: args.responseId } : {}),
          ...(args.resultJson !== undefined ? { resultJson: args.resultJson } : {}),
          ...(args.errorJson !== undefined ? { errorJson: args.errorJson } : {}),
          ...(args.costUsdMicros !== undefined
            ? { costUsdMicros: args.costUsdMicros }
            : {}),
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      const batch = batchOpt.value;
      const nextProcessing = Math.max(0, batch.processingCount - 1);
      const nextSucceeded =
        batch.succeededCount + (args.status === "succeeded" ? 1 : 0);
      const nextErrored = batch.erroredCount + (args.status === "errored" ? 1 : 0);
      const nextCanceled =
        batch.canceledCount + (args.status === "canceled" ? 1 : 0);
      const nextExpired = batch.expiredCount + (args.status === "expired" ? 1 : 0);
      const terminalStatus =
        nextProcessing === 0
          ? batch.status === "canceling"
            ? ("canceled" as const)
            : ("ended" as const)
          : batch.status;

      yield* writer
        .table("inferenceBatches")
        .patch(batch._id, {
          processingCount: nextProcessing,
          succeededCount: nextSucceeded,
          erroredCount: nextErrored,
          canceledCount: nextCanceled,
          expiredCount: nextExpired,
          status: terminalStatus,
          ...(nextProcessing === 0 ? { endedMs: args.nowMs } : {}),
          updatedMs: args.nowMs,
        })
        .pipe(Effect.orDie);

      return yield* reader
        .table("inferenceBatches")
        .get(batch._id)
        .pipe(Effect.orDie);
    }),
);

const getInferenceBatchInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "getInferenceBatchInternal",
  ({ batchId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("inferenceBatches")
        .index("by_batchId", (q) => q.eq("batchId", batchId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const listInferenceBatchItemsInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "listInferenceBatchItemsInternal",
  ({ batchId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      return yield* reader
        .table("inferenceBatchItems")
        .index("by_batch_customId", (q) => q.eq("batchId", batchId))
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertUserProfileInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "upsertUserProfileInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("userProfiles")
        .index("by_profileId", (q) => q.eq("profileId", args.profileId))
        .first()
        .pipe(Effect.orDie);

      const doc = {
        profileId: args.profileId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.externalUserId !== undefined
          ? { externalUserId: args.externalUserId }
          : {}),
        ...(args.displayName !== undefined ? { displayName: args.displayName } : {}),
        traitsJson: args.traitsJson,
        preferencesJson: args.preferencesJson,
        ...(args.memoryStoreId !== undefined
          ? { memoryStoreId: args.memoryStoreId }
          : {}),
        ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        createdMs: Option.isSome(existing) ? existing.value.createdMs : args.nowMs,
        updatedMs: args.nowMs,
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("userProfiles")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("userProfiles")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("userProfiles").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("userProfiles").get(id).pipe(Effect.orDie);
    }),
);

const getUserProfileInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "getUserProfileInternal",
  ({ profileId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("userProfiles")
        .index("by_profileId", (q) => q.eq("profileId", profileId))
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

const upsertDeploymentInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "upsertDeploymentInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("deployments")
        .index("by_deploymentId", (q) => q.eq("deploymentId", args.deploymentId))
        .first()
        .pipe(Effect.orDie);

      const doc = {
        deploymentId: args.deploymentId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        name: args.name,
        agentId: args.agentId,
        ...(args.agentVersion !== undefined
          ? { agentVersion: args.agentVersion }
          : {}),
        ...(args.agentOverridesJson !== undefined
          ? { agentOverridesJson: args.agentOverridesJson }
          : {}),
        environmentId: args.environmentId,
        vaultIds: args.vaultIds,
        memoryStoreIds: args.memoryStoreIds,
        resourcesJson: args.resourcesJson,
        initialEventsJson: args.initialEventsJson,
        triggerKind: args.triggerKind,
        ...(args.cronExpression !== undefined
          ? { cronExpression: args.cronExpression }
          : {}),
        ...(args.timezone !== undefined ? { timezone: args.timezone } : {}),
        ...(args.budgetUsdMicros !== undefined
          ? { budgetUsdMicros: args.budgetUsdMicros }
          : {}),
        status: args.status,
        ...(args.pausedReasonJson !== undefined
          ? { pausedReasonJson: args.pausedReasonJson }
          : {}),
        ...(args.nextRunMs !== undefined ? { nextRunMs: args.nextRunMs } : {}),
        ...(args.metadata !== undefined ? { metadata: args.metadata } : {}),
        createdByAccountId: Option.isSome(existing)
          ? existing.value.createdByAccountId
          : args.actorAccountId,
        createdMs: Option.isSome(existing) ? existing.value.createdMs : args.nowMs,
        updatedMs: args.nowMs,
        ...(args.status === "archived" ? { archivedMs: args.nowMs } : {}),
      };

      if (Option.isSome(existing)) {
        yield* writer
          .table("deployments")
          .replace(existing.value._id, doc)
          .pipe(Effect.orDie);
        return yield* reader
          .table("deployments")
          .get(existing.value._id)
          .pipe(Effect.orDie);
      }
      const id = yield* writer.table("deployments").insert(doc).pipe(Effect.orDie);
      return yield* reader.table("deployments").get(id).pipe(Effect.orDie);
    }),
);

const recordDeploymentRunInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "recordDeploymentRunInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const id = yield* writer
        .table("deploymentRuns")
        .insert({
          deploymentRunId: args.deploymentRunId,
          deploymentId: args.deploymentId,
          ownerScope: args.ownerScope,
          ownerId: args.ownerId,
          ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
          triggerType: args.triggerType,
          ...(args.scheduledAtMs !== undefined
            ? { scheduledAtMs: args.scheduledAtMs }
            : {}),
          ...(args.sessionId !== undefined ? { sessionId: args.sessionId } : {}),
          agentSnapshotJson: args.agentSnapshotJson,
          hasError: args.errorType !== undefined,
          ...(args.errorType !== undefined ? { errorType: args.errorType } : {}),
          ...(args.errorMessage !== undefined
            ? { errorMessage: args.errorMessage }
            : {}),
          createdMs: args.createdMs,
          ...(args.endedMs !== undefined ? { endedMs: args.endedMs } : {}),
        })
        .pipe(Effect.orDie);
      return yield* reader.table("deploymentRuns").get(id).pipe(Effect.orDie);
    }),
);

const listDeploymentRunsInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "listDeploymentRunsInternal",
  ({ deploymentId, hasErrorOnly }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      if (hasErrorOnly) {
        return yield* reader
          .table("deploymentRuns")
          .index(
            "by_deployment_error",
            (q) => q.eq("deploymentId", deploymentId).eq("hasError", true),
            "desc",
          )
          .collect()
          .pipe(Effect.orDie);
      }
      return yield* reader
        .table("deploymentRuns")
        .index(
          "by_deployment_created",
          (q) => q.eq("deploymentId", deploymentId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
    }),
);

const upsertWebhookEndpointInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "upsertWebhookEndpointInternal",
  (args) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const writer = yield* DatabaseWriter;
      const existing = yield* reader
        .table("webhookEndpoints")
        .index("by_webhookEndpointId", (q) =>
          q.eq("webhookEndpointId", args.webhookEndpointId),
        )
        .first()
        .pipe(Effect.orDie);

      const doc = {
        webhookEndpointId: args.webhookEndpointId,
        ownerScope: args.ownerScope,
        ownerId: args.ownerId,
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        ...(args.teamId !== undefined ? { teamId: args.teamId } : {}),
        url: args.url,
        eventTypes: args.eventTypes,
        secretEnc: args.secretEnc,
        secretDigest: args.secretDigest,
        keyVersion: args.keyVersion,
        status: args.status,
        ...(args.disabledReason !== undefined
          ? { disabledReason: args.disabledReason }
          : {}),
        createdByAccountId: Option.isSome(existing)
          ? existing.value.createdByAccountId
          : args.actorAccountId,
        createdMs: Option.isSome(existing) ? existing.value.createdMs : args.nowMs,
        updatedMs: args.nowMs,
      };

      const rowId = Option.isSome(existing)
        ? (yield* writer
            .table("webhookEndpoints")
            .replace(existing.value._id, doc)
            .pipe(Effect.orDie),
          existing.value._id)
        : yield* writer.table("webhookEndpoints").insert(doc).pipe(Effect.orDie);

      const saved = yield* reader
        .table("webhookEndpoints")
        .get(rowId)
        .pipe(Effect.orDie);
      return toPublicWebhookMetadata(saved);
    }),
);

const listWebhookEndpointsMetadataInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "listWebhookEndpointsMetadataInternal",
  ({ ownerScope, ownerId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const rows = yield* reader
        .table("webhookEndpoints")
        .index(
          "by_owner_status",
          (q) => q.eq("ownerScope", ownerScope).eq("ownerId", ownerId),
          "desc",
        )
        .collect()
        .pipe(Effect.orDie);
      return rows.map(toPublicWebhookMetadata);
    }),
);

const getWebhookEndpointSecretInternal = FunctionImpl.make(
  schema,
  platformApiSpec,
  "getWebhookEndpointSecretInternal",
  ({ webhookEndpointId }) =>
    Effect.gen(function* () {
      const reader = yield* DatabaseReader;
      const found = yield* reader
        .table("webhookEndpoints")
        .index("by_webhookEndpointId", (q) =>
          q.eq("webhookEndpointId", webhookEndpointId),
        )
        .first()
        .pipe(Effect.orDie);
      return Option.getOrNull(found);
    }),
);

export default GroupImpl.make(schema, platformApiSpec).pipe(
  Layer.provide(upsertWorkspaceFileInternal),
  Layer.provide(getWorkspaceFileInternal),
  Layer.provide(listWorkspaceFilesInternal),
  Layer.provide(deleteWorkspaceFileInternal),
  Layer.provide(upsertSkillWithVersionInternal),
  Layer.provide(listSkillsByOwnerInternal),
  Layer.provide(listSkillVersionsInternal),
  Layer.provide(createInferenceBatchInternal),
  Layer.provide(settleInferenceBatchItemInternal),
  Layer.provide(getInferenceBatchInternal),
  Layer.provide(listInferenceBatchItemsInternal),
  Layer.provide(upsertUserProfileInternal),
  Layer.provide(getUserProfileInternal),
  Layer.provide(upsertDeploymentInternal),
  Layer.provide(recordDeploymentRunInternal),
  Layer.provide(listDeploymentRunsInternal),
  Layer.provide(upsertWebhookEndpointInternal),
  Layer.provide(listWebhookEndpointsMetadataInternal),
  Layer.provide(getWebhookEndpointSecretInternal),
  GroupImpl.finalize,
);
