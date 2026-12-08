import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import conversationsTable from "./_generated/tables/conversations";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ConversationAccessSchema,
  ProviderCapabilitiesSchema,
  ProviderHarnessSchema,
} from "./shared/schemas";

export class ConversationNotFoundError extends Schema.TaggedError<
  ConversationNotFoundError,
  { readonly brand: unique symbol }
>()("ConversationNotFoundError", {
  externalId: Schema.String,
}) {}

export const DeleteConversationResult = Schema.Struct({
  scheduled: Schema.Boolean,
  externalId: Schema.String,
});

export const DeleteCascadeBatchResult = Schema.Struct({
  deletedCount: Schema.Number,
  done: Schema.Boolean,
});

export const ForkConversationResult = Schema.Struct({
  conversation: conversationsTable.Doc,
  copiedTurns: Schema.Number,
  copiedEvents: Schema.Number,
  forkedAtTurnId: Schema.NullOr(Schema.String),
});

export const AutoSettleSweepResult = Schema.Struct({
  settledCount: Schema.Number,
  settledConversationIds: Schema.Array(Schema.String),
  skippedOptOutCount: Schema.Number,
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      args: () => ({
        archived: Schema.optional(Schema.Boolean),
        limit: Schema.optional(Schema.Number),
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(conversationsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({ externalId: Schema.String }),
      returns: () => Schema.NullOr(conversationsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "ensure",
      args: () => ({
        externalId: Schema.optional(Schema.String),
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        access: Schema.optional(ConversationAccessSchema),
        memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
        isShared: Schema.optional(Schema.Boolean),
        title: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        sourceDevice: Schema.optional(Schema.String),
        providerAccountId: Schema.optional(Schema.String),
        harness: Schema.optional(ProviderHarnessSchema),
        providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
        forkedFromConversationId: Schema.optional(Schema.String),
        forkedAtTurnId: Schema.optional(Schema.String),
        parentSessionId: Schema.optional(Schema.String),
        isSideChat: Schema.optional(Schema.Boolean),
      }),
      returns: () => conversationsTable.Doc,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updateMeta",
      args: () => ({
        externalId: Schema.String,
        title: Schema.optional(Schema.String),
        pinned: Schema.optional(Schema.Boolean),
        archived: Schema.optional(Schema.Boolean),
        archivedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
        settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
        snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
        autoSettleOptOut: Schema.optional(Schema.Boolean),
        lastReadAtMs: Schema.optional(Schema.Number),
        unread: Schema.optional(Schema.Boolean),
        parentSessionId: Schema.optional(Schema.NullOr(Schema.String)),
        isSideChat: Schema.optional(Schema.Boolean),
        teamId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        access: Schema.optional(ConversationAccessSchema),
        memberAccountIds: Schema.optional(Schema.Array(Schema.String)),
        isShared: Schema.optional(Schema.Boolean),
        workspace: Schema.optional(Schema.String),
        sourceDevice: Schema.optional(Schema.String),
        providerAccountId: Schema.optional(Schema.String),
        harness: Schema.optional(ProviderHarnessSchema),
        providerCapabilities: Schema.optional(ProviderCapabilitiesSchema),
      }),
      returns: () => conversationsTable.Doc,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "forkConversation",
      args: () => ({
        sourceExternalId: Schema.String,
        forkAtTurnId: Schema.optional(Schema.String),
        newExternalId: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
      }),
      returns: () => ForkConversationResult,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "settleConversation",
      args: () => ({
        externalId: Schema.String,
        settled: Schema.Boolean,
        autoSettleOptOut: Schema.optional(Schema.Boolean),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => conversationsTable.Doc,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "snoozeConversation",
      args: () => ({
        externalId: Schema.String,
        snoozedUntilMs: Schema.NullOr(Schema.Number),
      }),
      returns: () => conversationsTable.Doc,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "markReadState",
      args: () => ({
        externalId: Schema.String,
        unread: Schema.Boolean,
        readAtMs: Schema.optional(Schema.Number),
      }),
      returns: () => conversationsTable.Doc,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "promoteSideChat",
      args: () => ({
        externalId: Schema.String,
        title: Schema.optional(Schema.String),
      }),
      returns: () => conversationsTable.Doc,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "deleteConversation",
      args: () => ({
        externalId: Schema.String,
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => DeleteConversationResult,
      error: () => ConversationNotFoundError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "autoSettleInactiveInternal",
      args: () => ({
        accountId: Schema.optional(Schema.String),
        inactiveDays: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => AutoSettleSweepResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "autoSettleForMergedPrInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.optional(Schema.String),
        branchName: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => AutoSettleSweepResult,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteCascadeBatch",
      args: () => ({
        accountId: Schema.String,
        externalId: Schema.String,
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => DeleteCascadeBatchResult,
    }),
  );
