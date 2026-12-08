import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import cmkConfigurationsTable from "./_generated/tables/cmkConfigurations";
import conversationsTable from "./_generated/tables/conversations";
import tenantEncryptionKeysTable from "./_generated/tables/tenantEncryptionKeys";
import turnEventsTable from "./_generated/tables/turnEvents";
import turnsTable from "./_generated/tables/turns";
import {
  DurableTurnRequestSchema,
  TurnCheckpointSnapshotSchema,
} from "./shared/schemas";

const TenantScopeSchema = Schema.Literals(["account", "team", "workspace"]);
const KmsProviderSchema = Schema.Literals(["gcp_kms", "aws_kms", "local_dev"]);
const CmkKmsProviderSchema = Schema.Literals(["gcp_kms", "aws_kms"]);
const TenantDekStatusSchema = Schema.Literals([
  "active",
  "decrypt_only",
  "revoked",
]);
const CmkStatusSchema = Schema.Literals([
  "pending_verify",
  "active",
  "key_unavailable",
  "revoked",
]);

export const BackfillAccountSummarySchema = Schema.Struct({
  accountId: Schema.String,
  email: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  githubLogin: Schema.optional(Schema.String),
  conversationSampleCount: Schema.Number,
});

export const BackfillConversationsPageSchema = Schema.Struct({
  page: Schema.Array(conversationsTable.Doc),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

export const BackfillTurnsPageSchema = Schema.Struct({
  page: Schema.Array(turnsTable.Doc),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

export const BackfillTurnEventsPageSchema = Schema.Struct({
  page: Schema.Array(turnEventsTable.Doc),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

export const PatchConversationBackfillResultSchema = Schema.Struct({
  patched: Schema.Boolean,
  skippedReason: Schema.optional(Schema.String),
});

export const TurnBackfillPatchItemSchema = Schema.Struct({
  docId: Id("turns"),
  accountId: Schema.String,
  turnId: Schema.String,
  expectedUpdatedMs: Schema.Number,
  request: Schema.optional(DurableTurnRequestSchema),
  workspace: Schema.optional(Schema.String),
  snapshot: Schema.optional(TurnCheckpointSnapshotSchema),
  error: Schema.optional(Schema.String),
});

export const PatchTurnsBackfillResultSchema = Schema.Struct({
  patchedCount: Schema.Number,
  skippedTurnIds: Schema.Array(Schema.String),
});

export const TurnEventBackfillPatchItemSchema = Schema.Struct({
  docId: Id("turnEvents"),
  accountId: Schema.String,
  conversationId: Schema.String,
  sequence: Schema.Number,
  expectedText: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  expectedToolArgs: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  expectedDiff: Schema.optional(Schema.String),
  diff: Schema.optional(Schema.String),
});

export const PatchTurnEventsBackfillResultSchema = Schema.Struct({
  patchedCount: Schema.Number,
  skippedSequences: Schema.Array(Schema.Number),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getActiveTenantKeyInternal",
      args: () => ({
        tenantScope: TenantScopeSchema,
        tenantId: Schema.String,
      }),
      returns: () => Schema.NullOr(tenantEncryptionKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTenantKeyByEpochInternal",
      args: () => ({
        tenantScope: TenantScopeSchema,
        tenantId: Schema.String,
        keyEpoch: Schema.Number,
      }),
      returns: () => Schema.NullOr(tenantEncryptionKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTenantKeysInternal",
      args: () => ({
        tenantScope: TenantScopeSchema,
        tenantId: Schema.String,
      }),
      returns: () => Schema.Array(tenantEncryptionKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listKeysNeedingRekeyInternal",
      args: () => ({
        targetKmsKeyVersion: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(tenantEncryptionKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertTenantKeyInternal",
      args: () => ({
        tenantScope: TenantScopeSchema,
        tenantId: Schema.String,
        keyEpoch: Schema.Number,
        kmsProvider: KmsProviderSchema,
        kmsKeyResource: Schema.String,
        kmsKeyVersion: Schema.String,
        hkdfSaltKeyVersion: Schema.optional(Schema.String),
        wrappedDekB64: Schema.String,
        cmkConfigId: Schema.optional(Schema.String),
        status: TenantDekStatusSchema,
        writeCountEstimate: Schema.Number,
        createdMs: Schema.Number,
        rotatedAtMs: Schema.optional(Schema.Number),
        revokedAtMs: Schema.optional(Schema.Number),
      }),
      returns: () => tenantEncryptionKeysTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "rotateTenantKeyInternal",
      args: () => ({
        tenantScope: TenantScopeSchema,
        tenantId: Schema.String,
        kmsProvider: KmsProviderSchema,
        kmsKeyResource: Schema.String,
        kmsKeyVersion: Schema.String,
        wrappedDekB64: Schema.String,
        cmkConfigId: Schema.optional(Schema.String),
        nowMs: Schema.Number,
      }),
      returns: () => tenantEncryptionKeysTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "rekeyWrappedDekInternal",
      args: () => ({
        tenantScope: TenantScopeSchema,
        tenantId: Schema.String,
        keyEpoch: Schema.Number,
        kmsKeyVersion: Schema.String,
        wrappedDekB64: Schema.String,
      }),
      returns: () => Schema.NullOr(tenantEncryptionKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getTeamCmkConfigInternal",
      args: () => ({ teamId: Schema.String }),
      returns: () => Schema.NullOr(cmkConfigurationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getCmkConfigByIdInternal",
      args: () => ({ cmkKeyId: Schema.String }),
      returns: () => Schema.NullOr(cmkConfigurationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertCmkConfigInternal",
      args: () => ({
        teamId: Schema.String,
        cmkKeyId: Schema.String,
        kmsProvider: CmkKmsProviderSchema,
        kmsKeyResource: Schema.String,
        serviceAccountEmail: Schema.String,
        status: CmkStatusSchema,
        lastVerifiedMs: Schema.Number,
        createdMs: Schema.Number,
      }),
      returns: () => cmkConfigurationsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateCmkConfigStatusInternal",
      args: () => ({
        teamId: Schema.String,
        status: CmkStatusSchema,
        lastVerifiedMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(cmkConfigurationsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listAccountsForBackfillInternal",
      args: () => ({
        query: Schema.optional(Schema.String),
        accountId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(BackfillAccountSummarySchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listConversationsPageForBackfillInternal",
      args: () => ({
        accountId: Schema.optional(Schema.String),
        externalId: Schema.optional(Schema.String),
        cursor: Schema.optional(Schema.NullOr(Schema.String)),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => BackfillConversationsPageSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTurnsPageForBackfillInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        cursor: Schema.optional(Schema.NullOr(Schema.String)),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => BackfillTurnsPageSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listTurnEventsPageForBackfillInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        cursor: Schema.optional(Schema.NullOr(Schema.String)),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => BackfillTurnEventsPageSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "patchConversationBackfillInternal",
      args: () => ({
        docId: Id("conversations"),
        accountId: Schema.String,
        externalId: Schema.String,
        expectedTitle: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
        expectedTriageSummary: Schema.optional(Schema.String),
        triageSummary: Schema.optional(Schema.String),
        expectedBlockedQuestion: Schema.optional(Schema.String),
        blockedQuestion: Schema.optional(Schema.String),
      }),
      returns: () => PatchConversationBackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "patchTurnsBackfillBatchInternal",
      args: () => ({
        patches: Schema.Array(TurnBackfillPatchItemSchema),
      }),
      returns: () => PatchTurnsBackfillResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "patchTurnEventsBackfillBatchInternal",
      args: () => ({
        patches: Schema.Array(TurnEventBackfillPatchItemSchema),
      }),
      returns: () => PatchTurnEventsBackfillResultSchema,
    }),
  );
