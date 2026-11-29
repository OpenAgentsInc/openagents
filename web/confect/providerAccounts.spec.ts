import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import providerAccountsTable from "./_generated/tables/providerAccounts";
import providerAccountSecretsTable from "./_generated/tables/providerAccountSecrets";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  LocalDiscoveredProviderAccountInputSchema,
  ProviderAccountStatusSchema,
  ProviderAuthKindSchema,
  ProviderBackendSchema,
  ProviderExecutionScopeSchema,
  ProviderKindSchema,
  ProviderModelInfoSchema,
} from "./shared/schemas";

export class ProviderAccountForbiddenError extends Schema.TaggedError<
  ProviderAccountForbiddenError,
  { readonly brand: unique symbol }
>()("ProviderAccountForbiddenError", {
  reason: Schema.String,
}) {}

export class InvalidProviderAccountError extends Schema.TaggedError<
  InvalidProviderAccountError,
  { readonly brand: unique symbol }
>()("InvalidProviderAccountError", {
  reason: Schema.String,
}) {}

const SecretWithAccountSchema = Schema.Struct({
  account: providerAccountsTable.Doc,
  secret: providerAccountSecretsTable.Doc,
});

const AcquireRefreshLockResultSchema = Schema.Struct({
  status: Schema.Literals(["acquired", "locked", "not_found"]),
  lockUntilMs: Schema.optional(Schema.Number),
  secret: Schema.optional(providerAccountSecretsTable.Doc),
  account: Schema.optional(providerAccountsTable.Doc),
});

const RefreshMutationResultSchema = Schema.Struct({
  applied: Schema.Boolean,
  account: Schema.optional(providerAccountsTable.Doc),
});

const DeletedProviderSecretSchema = Schema.Struct({
  accountId: Schema.String,
  providerAccountId: Schema.String,
  secretEnc: Schema.String,
  keyVersion: Schema.String,
});

export default GroupSpec.make()
  // ---- Public functions (RequireAccount, ZERO reads from providerAccountSecrets) ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "list",
      args: () => ({
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(providerAccountsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "get",
      args: () => ({
        providerAccountId: Schema.String,
      }),
      returns: () => Schema.NullOr(providerAccountsTable.Doc),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "disconnect",
      args: () => ({
        providerAccountId: Schema.String,
      }),
      returns: () => Schema.Struct({ disconnected: Schema.Boolean }),
      error: () => ProviderAccountForbiddenError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "syncLocalDiscovered",
      args: () => ({
        desktopHostId: Schema.String,
        hostLabel: Schema.optional(Schema.String),
        accounts: Schema.Array(LocalDiscoveredProviderAccountInputSchema),
      }),
      returns: () => Schema.Array(providerAccountsTable.Doc),
      error: () => InvalidProviderAccountError,
    }).middleware(RequireAccount),
  )
  // ---- Strictly server-internal functions (isInternal: true, NO RequireAccount) ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listInternal",
      args: () => ({
        accountId: Schema.String,
        teamId: Schema.optional(Schema.String),
      }),
      returns: () => Schema.Array(providerAccountsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getAccountInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
      }),
      returns: () => Schema.NullOr(providerAccountsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertAccountWithSecretInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
        teamId: Schema.optional(Schema.String),
        provider: ProviderKindSchema,
        label: Schema.String,
        authKind: ProviderAuthKindSchema,
        backend: Schema.optional(ProviderBackendSchema),
        executionScope: ProviderExecutionScopeSchema,
        desktopHostId: Schema.optional(Schema.String),
        identitySummary: Schema.String,
        availableModels: Schema.Array(ProviderModelInfoSchema),
        status: ProviderAccountStatusSchema,
        statusDetail: Schema.optional(Schema.String),
        resetAtMs: Schema.optional(Schema.Number),
        secretEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => providerAccountsTable.Doc,
      error: () =>
        Schema.Union([
          ProviderAccountForbiddenError,
          InvalidProviderAccountError,
        ]),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertLocalDiscoveredInternal",
      args: () => ({
        accountId: Schema.String,
        desktopHostId: Schema.String,
        hostLabel: Schema.optional(Schema.String),
        accounts: Schema.Array(LocalDiscoveredProviderAccountInputSchema),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(providerAccountsTable.Doc),
      error: () => InvalidProviderAccountError,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSecretInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
      }),
      returns: () => Schema.NullOr(SecretWithAccountSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "acquireRefreshLockInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
        lockTtlMs: Schema.optional(Schema.Number),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => AcquireRefreshLockResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "completeRefreshInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
        expectedLockUntilMs: Schema.optional(Schema.Number),
        secretEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
        status: ProviderAccountStatusSchema,
        statusDetail: Schema.optional(Schema.String),
        clearStatusDetail: Schema.optional(Schema.Boolean),
        resetAtMs: Schema.optional(Schema.Number),
        clearResetAt: Schema.optional(Schema.Boolean),
        availableModels: Schema.optional(Schema.Array(ProviderModelInfoSchema)),
        identitySummary: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => RefreshMutationResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "releaseRefreshLockInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
        expectedLockUntilMs: Schema.optional(Schema.Number),
        status: Schema.optional(ProviderAccountStatusSchema),
        statusDetail: Schema.optional(Schema.String),
        clearStatusDetail: Schema.optional(Schema.Boolean),
        resetAtMs: Schema.optional(Schema.Number),
        clearResetAt: Schema.optional(Schema.Boolean),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => RefreshMutationResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateAccountMetadataInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
        status: Schema.optional(ProviderAccountStatusSchema),
        statusDetail: Schema.optional(Schema.String),
        clearStatusDetail: Schema.optional(Schema.Boolean),
        resetAtMs: Schema.optional(Schema.Number),
        clearResetAt: Schema.optional(Schema.Boolean),
        availableModels: Schema.optional(Schema.Array(ProviderModelInfoSchema)),
        label: Schema.optional(Schema.String),
        identitySummary: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(providerAccountsTable.Doc),
      error: () => ProviderAccountForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteAccountInternal",
      args: () => ({
        accountId: Schema.String,
        providerAccountId: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          deleted: Schema.Boolean,
          deletedSecret: Schema.optional(DeletedProviderSecretSchema),
        }),
      error: () => ProviderAccountForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "savePendingOAuthInternal",
      args: () => ({
        accountId: Schema.String,
        flowId: Schema.String,
        secretEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.Number,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Struct({ saved: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getPendingOAuthInternal",
      args: () => ({
        accountId: Schema.optional(Schema.String),
        flowId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(providerAccountSecretsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "consumePendingOAuthInternal",
      args: () => ({
        accountId: Schema.optional(Schema.String),
        flowId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(providerAccountSecretsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupExpiredPendingOAuthInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Struct({ deleted: Schema.Number }),
    }),
  );
