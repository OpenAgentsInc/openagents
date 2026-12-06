import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import deploymentRunsTable from "./_generated/tables/deploymentRuns";
import deploymentsTable from "./_generated/tables/deployments";
import inferenceBatchItemsTable from "./_generated/tables/inferenceBatchItems";
import inferenceBatchesTable from "./_generated/tables/inferenceBatches";
import skillVersionsTable from "./_generated/tables/skillVersions";
import skillsTable from "./_generated/tables/skills";
import userProfilesTable from "./_generated/tables/userProfiles";
import webhookEndpointsTable from "./_generated/tables/webhookEndpoints";
import workspaceFilesTable from "./_generated/tables/workspaceFiles";
import {
  DeploymentRunErrorTypeSchema,
  DeploymentStatusSchema,
  DeploymentTriggerKindSchema,
  InferenceBatchItemStatusSchema,
  InferenceBatchWireFormatSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
  SkillOwnerScopeSchema,
  WebhookEndpointStatusSchema,
  WorkspaceFileKindSchema,
} from "./shared/protocolPrimitives";

export const WebhookEndpointPublicMetadataSchema = Schema.Struct({
  webhookEndpointId: Schema.String,
  ownerScope: ResourceOwnerScopeSchema,
  ownerId: Schema.String,
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  url: Schema.String,
  eventTypes: Schema.Array(Schema.String),
  secretDigest: Schema.String,
  keyVersion: Schema.String,
  status: WebhookEndpointStatusSchema,
  disabledReason: Schema.optional(Schema.String),
  createdByAccountId: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
});

export const BatchItemSeedSchema = Schema.Struct({
  customId: Schema.String,
  paramsJson: Schema.String,
});

/**
 * Strictly server-internal Confect group for `/v1/files`, `/v1/skills`,
 * `/v1/messages/batches` (`/v1/responses/batches`), `/v1/user_profiles`,
 * `/v1/deployments`, `/v1/deployment_runs`, and `/v1/webhook_endpoints`.
 * Encrypted HMAC secrets (`webhookEndpoints.secretEnc`) NEVER leave internal bounds.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertWorkspaceFileInternal",
      args: () => ({
        fileId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        scopeSessionId: Schema.optional(Schema.String),
        kind: WorkspaceFileKindSchema,
        filename: Schema.String,
        mimeType: Schema.String,
        sizeBytes: Schema.Number,
        sha256: Schema.String,
        storageId: Schema.optional(Schema.String),
        extractedText: Schema.optional(Schema.String),
        tokenCount: Schema.optional(Schema.Number),
        cmkKeyId: Schema.optional(Schema.String),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => workspaceFilesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getWorkspaceFileInternal",
      args: () => ({
        fileId: Schema.String,
      }),
      returns: () => Schema.NullOr(workspaceFilesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listWorkspaceFilesInternal",
      args: () => ({
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        scopeSessionId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(workspaceFilesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteWorkspaceFileInternal",
      args: () => ({
        fileId: Schema.String,
        deletedMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(workspaceFilesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSkillWithVersionInternal",
      args: () => ({
        skillId: Schema.String,
        skillVersionId: Schema.String,
        ownerScope: SkillOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        name: Schema.String,
        displayTitle: Schema.String,
        description: Schema.String,
        version: Schema.String,
        category: Schema.optional(Schema.String),
        tags: Schema.Array(Schema.String),
        skillMd: Schema.String,
        filesManifestJson: Schema.String,
        allowedOperations: Schema.Array(Schema.String),
        hooksJson: Schema.optional(Schema.String),
        sha256: Schema.String,
        sizeBytes: Schema.Number,
        metadata: Schema.optional(MetadataRecordSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          skill: skillsTable.Doc,
          skillVersion: skillVersionsTable.Doc,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSkillsByOwnerInternal",
      args: () => ({
        ownerScope: SkillOwnerScopeSchema,
        ownerId: Schema.String,
      }),
      returns: () => Schema.Array(skillsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSkillVersionsInternal",
      args: () => ({
        skillId: Schema.String,
      }),
      returns: () => Schema.Array(skillVersionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createInferenceBatchInternal",
      args: () => ({
        batchId: Schema.String,
        wireFormat: InferenceBatchWireFormatSchema,
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        idempotencyKey: Schema.optional(Schema.String),
        items: Schema.Array(BatchItemSeedSchema),
        createdMs: Schema.Number,
        expiresMs: Schema.Number,
      }),
      returns: () => inferenceBatchesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "settleInferenceBatchItemInternal",
      args: () => ({
        batchId: Schema.String,
        customId: Schema.String,
        status: InferenceBatchItemStatusSchema,
        responseId: Schema.optional(Schema.String),
        resultJson: Schema.optional(Schema.String),
        errorJson: Schema.optional(Schema.String),
        costUsdMicros: Schema.optional(Schema.Number),
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(inferenceBatchesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getInferenceBatchInternal",
      args: () => ({
        batchId: Schema.String,
      }),
      returns: () => Schema.NullOr(inferenceBatchesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listInferenceBatchItemsInternal",
      args: () => ({
        batchId: Schema.String,
      }),
      returns: () => Schema.Array(inferenceBatchItemsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertUserProfileInternal",
      args: () => ({
        profileId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        externalUserId: Schema.optional(Schema.String),
        displayName: Schema.optional(Schema.String),
        traitsJson: Schema.String,
        preferencesJson: Schema.String,
        memoryStoreId: Schema.optional(Schema.String),
        metadata: Schema.optional(MetadataRecordSchema),
        nowMs: Schema.Number,
      }),
      returns: () => userProfilesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getUserProfileInternal",
      args: () => ({
        profileId: Schema.String,
      }),
      returns: () => Schema.NullOr(userProfilesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertDeploymentInternal",
      args: () => ({
        deploymentId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        name: Schema.String,
        agentId: Schema.String,
        agentVersion: Schema.optional(Schema.Number),
        agentOverridesJson: Schema.optional(Schema.String),
        environmentId: Schema.String,
        vaultIds: Schema.Array(Schema.String),
        memoryStoreIds: Schema.Array(Schema.String),
        resourcesJson: Schema.String,
        initialEventsJson: Schema.String,
        triggerKind: DeploymentTriggerKindSchema,
        cronExpression: Schema.optional(Schema.String),
        timezone: Schema.optional(Schema.String),
        budgetUsdMicros: Schema.optional(Schema.Number),
        status: DeploymentStatusSchema,
        pausedReasonJson: Schema.optional(Schema.String),
        nextRunMs: Schema.optional(Schema.Number),
        metadata: Schema.optional(MetadataRecordSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => deploymentsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordDeploymentRunInternal",
      args: () => ({
        deploymentRunId: Schema.String,
        deploymentId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        triggerType: DeploymentTriggerKindSchema,
        scheduledAtMs: Schema.optional(Schema.Number),
        sessionId: Schema.optional(Schema.String),
        agentSnapshotJson: Schema.String,
        errorType: Schema.optional(DeploymentRunErrorTypeSchema),
        errorMessage: Schema.optional(Schema.String),
        createdMs: Schema.Number,
        endedMs: Schema.optional(Schema.Number),
      }),
      returns: () => deploymentRunsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listDeploymentRunsInternal",
      args: () => ({
        deploymentId: Schema.String,
        hasErrorOnly: Schema.optional(Schema.Boolean),
      }),
      returns: () => Schema.Array(deploymentRunsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertWebhookEndpointInternal",
      args: () => ({
        webhookEndpointId: Schema.String,
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        url: Schema.String,
        eventTypes: Schema.Array(Schema.String),
        secretEnc: Schema.String,
        secretDigest: Schema.String,
        keyVersion: Schema.String,
        status: WebhookEndpointStatusSchema,
        disabledReason: Schema.optional(Schema.String),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => WebhookEndpointPublicMetadataSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listWebhookEndpointsMetadataInternal",
      args: () => ({
        ownerScope: ResourceOwnerScopeSchema,
        ownerId: Schema.String,
      }),
      returns: () => Schema.Array(WebhookEndpointPublicMetadataSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getWebhookEndpointSecretInternal",
      args: () => ({
        webhookEndpointId: Schema.String,
      }),
      returns: () => Schema.NullOr(webhookEndpointsTable.Doc),
    }),
  );
