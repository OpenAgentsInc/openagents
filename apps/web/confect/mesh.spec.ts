import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import meshApiKeysTable from "./_generated/tables/meshApiKeys";
import meshEarnPreferencesTable from "./_generated/tables/meshEarnPreferences";
import meshForgeJobsTable from "./_generated/tables/meshForgeJobs";

const MeshEarnModeSchema = Schema.Literals([
  "only_me",
  "both_me_first",
  "dedicated",
  "overnight_bare",
]);

const MeshEarnClassesSchema = Schema.Struct({
  pirate: Schema.Boolean,
  pylon: Schema.Boolean,
  wizard: Schema.Boolean,
  rogue: Schema.Boolean,
  builder: Schema.Boolean,
});

const MeshPrivacyTierSchema = Schema.Literals([
  "auto",
  "private",
  "hardened-os",
  "bare-metal",
  "tee",
]);

const MeshApiKeyScopeSchema = Schema.Literals([
  "mesh:inference",
  "mesh:forge",
  "mesh:read",
]);

const MeshForgeJobModeSchema = Schema.Literals([
  "surgical_lora",
  "jsonl_finetune",
]);

const MeshForgeJobStatusSchema = Schema.Literals([
  "queued",
  "running",
  "done",
  "failed",
]);

const MeshForgeJobEventSchema = Schema.Struct({
  atMs: Schema.Number,
  stage: Schema.String,
  summary: Schema.String,
  state: Schema.Literals(["done", "running", "failed", "pending"]),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getEarnPreferencesInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.NullOr(meshEarnPreferencesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertEarnPreferencesInternal",
      args: () => ({
        accountId: Schema.String,
        enabled: Schema.Boolean,
        mode: MeshEarnModeSchema,
        classes: MeshEarnClassesSchema,
        updatedAtMs: Schema.Number,
      }),
      returns: () => meshEarnPreferencesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listApiKeysByAccountInternal",
      args: () => ({ accountId: Schema.String }),
      returns: () => Schema.Array(meshApiKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getApiKeyByHashInternal",
      args: () => ({ keyHashSha256: Schema.String }),
      returns: () => Schema.NullOr(meshApiKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getApiKeyByIdInternal",
      args: () => ({ keyId: Schema.String }),
      returns: () => Schema.NullOr(meshApiKeysTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createApiKeyInternal",
      args: () => ({
        keyId: Schema.String,
        accountId: Schema.String,
        label: Schema.String,
        prefix: Schema.String,
        keyHashSha256: Schema.String,
        minTier: MeshPrivacyTierSchema,
        scopes: Schema.Array(MeshApiKeyScopeSchema),
        createdAtMs: Schema.Number,
        rotateKeyId: Schema.optional(Schema.String),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          rotatedKeyId: Schema.NullOr(Schema.String),
          key: Schema.NullOr(meshApiKeysTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateApiKeyInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.String,
        label: Schema.optional(Schema.String),
        minTier: Schema.optional(MeshPrivacyTierSchema),
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          key: Schema.NullOr(meshApiKeysTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeApiKeyInternal",
      args: () => ({
        accountId: Schema.String,
        keyId: Schema.String,
        revokedAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          code: Schema.optional(Schema.String),
          key: Schema.NullOr(meshApiKeysTable.Doc),
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "touchApiKeyLastUsedInternal",
      args: () => ({
        keyId: Schema.String,
        lastUsedAtMs: Schema.Number,
      }),
      returns: () => Schema.Struct({ ok: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listForgeJobsByAccountInternal",
      args: () => ({
        accountId: Schema.String,
        status: Schema.optional(MeshForgeJobStatusSchema),
      }),
      returns: () => Schema.Array(meshForgeJobsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getForgeJobByIdInternal",
      args: () => ({ jobId: Schema.String }),
      returns: () => Schema.NullOr(meshForgeJobsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createForgeJobInternal",
      args: () => ({
        jobId: Schema.String,
        accountId: Schema.String,
        name: Schema.String,
        baseModel: Schema.String,
        mode: MeshForgeJobModeSchema,
        status: MeshForgeJobStatusSchema,
        trainedTokens: Schema.Number,
        epochs: Schema.Number,
        manifestName: Schema.NullOr(Schema.String),
        adapterSha256: Schema.NullOr(Schema.String),
        surgeryJobId: Schema.NullOr(Schema.String),
        events: Schema.Array(MeshForgeJobEventSchema),
        createdAtMs: Schema.Number,
        updatedAtMs: Schema.Number,
      }),
      returns: () => meshForgeJobsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateForgeJobInternal",
      args: () => ({
        jobId: Schema.String,
        accountId: Schema.String,
        status: Schema.optional(MeshForgeJobStatusSchema),
        trainedTokens: Schema.optional(Schema.Number),
        adapterSha256: Schema.optional(Schema.NullOr(Schema.String)),
        events: Schema.optional(Schema.Array(MeshForgeJobEventSchema)),
        updatedAtMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          ok: Schema.Boolean,
          job: Schema.NullOr(meshForgeJobsTable.Doc),
        }),
    }),
  );
