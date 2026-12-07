import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import attentionRoutingRulesTable from "./_generated/tables/attentionRoutingRules";
import interactionsTable from "./_generated/tables/interactions";
import projectLibraryRevisionsTable from "./_generated/tables/projectLibraryRevisions";
import workItemsTable from "./_generated/tables/workItems";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  InteractionChoiceSchema,
  InteractionExternalBindingSchema,
  InteractionKindSchema,
  InteractionResumeModeSchema,
  InteractionStateSchema,
  InteractionTargetKindSchema,
  WorkExternalSourceSchema,
  WorkItemDispositionSchema,
  WorkItemKindSchema,
  WorkItemStateSchema,
  WorkRelationSchema,
} from "./shared/protocolPrimitives";

export class RevisionConflictError extends Schema.TaggedError<
  RevisionConflictError,
  { readonly brand: unique symbol }
>()("RevisionConflictError", {
  resourceId: Schema.String,
  expectedRevision: Schema.Number,
  currentRevision: Schema.Number,
}) {}

export class PrimitiveAccessDeniedError extends Schema.TaggedError<
  PrimitiveAccessDeniedError,
  { readonly brand: unique symbol }
>()("PrimitiveAccessDeniedError", {
  reason: Schema.String,
}) {}

export const PrimitiveMutationError = Schema.Union([
  RevisionConflictError,
  PrimitiveAccessDeniedError,
]);

/**
 * Confect group for Project-scoped OpenAgents Protocol (`v1`) primitives:
 *  - `interactions` (`openagents.session.v1.Interaction` + external reply correlation)
 *  - `workItems` (`openagents.work.v1.Item` work/milestone/decision graph)
 *  - `projectLibraryRevisions` (`openagents.workspace.v1.DocumentReplacement` + MCP Apps `artv_`)
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertInteractionInternal",
      args: () => ({
        interactionId: Schema.String,
        projectId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        accountId: Schema.String,
        recipientAccountId: Schema.optional(Schema.String),
        recipientRef: Schema.optional(Schema.String),
        targetKind: InteractionTargetKindSchema,
        targetId: Schema.String,
        targetSubId: Schema.optional(Schema.String),
        kind: InteractionKindSchema,
        state: InteractionStateSchema,
        title: Schema.String,
        prompt: Schema.String,
        choices: Schema.Array(InteractionChoiceSchema),
        allowFreeform: Schema.Boolean,
        draftPayloadJson: Schema.optional(Schema.String),
        contextArtifactId: Schema.optional(Schema.String),
        resumeMode: InteractionResumeModeSchema,
        externalBindings: Schema.Array(InteractionExternalBindingSchema),
        primaryReplyTokenDigest: Schema.optional(Schema.String),
        deadlineMs: Schema.optional(Schema.Number),
        nowMs: Schema.Number,
      }),
      returns: () => interactionsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "resolveInteractionInternal",
      args: () => ({
        interactionId: Schema.String,
        state: InteractionStateSchema,
        resolutionJson: Schema.optional(Schema.String),
        resolvedByAccountId: Schema.optional(Schema.String),
        resolvedByLabel: Schema.optional(Schema.String),
        nowMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(interactionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getInteractionByReplyTokenInternal",
      args: () => ({
        replyTokenDigest: Schema.String,
      }),
      returns: () => Schema.NullOr(interactionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listProjectInteractions",
      args: () => ({
        projectId: Schema.String,
        state: Schema.optional(InteractionStateSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(interactionsTable.Doc),
      error: () => PrimitiveAccessDeniedError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listAttentionInbox",
      args: () => ({
        state: Schema.optional(InteractionStateSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(interactionsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertWorkItemInternal",
      args: () => ({
        workItemId: Schema.String,
        projectId: Schema.String,
        teamId: Schema.optional(Schema.String),
        expectedRevision: Schema.optional(Schema.Number),
        kind: WorkItemKindSchema,
        title: Schema.String,
        body: Schema.String,
        accountableAccountId: Schema.optional(Schema.String),
        state: WorkItemStateSchema,
        disposition: Schema.optional(WorkItemDispositionSchema),
        frame: Schema.optional(Schema.String),
        acceptance: Schema.optional(Schema.String),
        relations: Schema.Array(WorkRelationSchema),
        resources: Schema.Array(Schema.String),
        labels: Schema.Array(Schema.String),
        dueAtMs: Schema.optional(Schema.Number),
        timeboxEstimateDays: Schema.optional(Schema.Number),
        externalSource: Schema.optional(WorkExternalSourceSchema),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => workItemsTable.Doc,
      error: () => RevisionConflictError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listProjectWorkItems",
      args: () => ({
        projectId: Schema.String,
        kind: Schema.optional(WorkItemKindSchema),
        state: Schema.optional(WorkItemStateSchema),
        disposition: Schema.optional(WorkItemDispositionSchema),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(workItemsTable.Doc),
      error: () => PrimitiveAccessDeniedError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "appendLibraryRevisionInternal",
      args: () => ({
        revisionId: Schema.String,
        itemId: Schema.String,
        projectId: Schema.String,
        expectedRevision: Schema.optional(Schema.Number),
        title: Schema.String,
        mimeType: Schema.String,
        content: Schema.String,
        summary: Schema.String,
        storageId: Schema.optional(Schema.String),
        sha256: Schema.String,
        byteLength: Schema.Number,
        mcpAppMetaJson: Schema.optional(Schema.String),
        bridgeActionSummary: Schema.optional(Schema.String),
        sourceConversationId: Schema.optional(Schema.String),
        sourceTurnId: Schema.optional(Schema.String),
        sourceWorkflowRunId: Schema.optional(Schema.String),
        actorAccountId: Schema.String,
        nowMs: Schema.Number,
      }),
      returns: () => projectLibraryRevisionsTable.Doc,
      error: () => RevisionConflictError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listLibraryRevisions",
      args: () => ({
        projectId: Schema.String,
        itemId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(projectLibraryRevisionsTable.Doc),
      error: () => PrimitiveAccessDeniedError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listWorkItemsByProjectInternal",
      args: () => ({
        projectId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(workItemsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listLibraryRevisionsInternal",
      args: () => ({
        itemId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(projectLibraryRevisionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertAttentionRoutingRuleInternal",
      args: () => ({
        ruleId: Schema.String,
        accountId: Schema.String,
        senderPattern: Schema.String,
        subjectContains: Schema.optional(Schema.String),
        targetProjectId: Schema.String,
        targetConversationId: Schema.optional(Schema.String),
        autoInject: Schema.Boolean,
        enabled: Schema.Boolean,
        hitCount: Schema.Number,
        nowMs: Schema.Number,
      }),
      returns: () => attentionRoutingRulesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAttentionRoutingRulesInternal",
      args: () => ({
        accountId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(attentionRoutingRulesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteAttentionRoutingRuleInternal",
      args: () => ({
        accountId: Schema.String,
        ruleId: Schema.String,
      }),
      returns: () => Schema.Boolean,
    }),
  );
