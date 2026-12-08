import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import cmkConfigurationsTable from "./_generated/tables/cmkConfigurations";
import tenantEncryptionKeysTable from "./_generated/tables/tenantEncryptionKeys";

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
  );
