import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import sharedSessionSnapshotsTable from "./_generated/tables/sharedSessionSnapshots";
import { SharedSessionVisibilitySchema } from "./tables/sharedSessionSnapshots";

export class ShareAlreadyExistsError extends Schema.TaggedError<
  ShareAlreadyExistsError,
  { readonly brand: unique symbol }
>()("ShareAlreadyExistsError", {
  shareId: Schema.String,
}) {}

export const ShareErrorUnion = Schema.Union([ShareAlreadyExistsError]);

export const ActiveShareLookupSchema = Schema.Struct({
  doc: sharedSessionSnapshotsTable.Doc,
  blobUrl: Schema.NullOr(Schema.String),
});

export const RevokeShareLookupSchema = Schema.Struct({
  doc: sharedSessionSnapshotsTable.Doc,
});

export const RevokeShareCommitResultSchema = Schema.Struct({
  deleted: Schema.Boolean,
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "generateShareUploadUrlInternal",
      args: () => ({}),
      returns: () => Schema.String,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "createShareInternal",
      args: () => ({
        shareId: Schema.String,
        ownerAccountId: Schema.optional(Schema.String),
        visibility: SharedSessionVisibilitySchema,
        encryptionAlg: Schema.optional(Schema.String),
        ivBase64Url: Schema.optional(Schema.String),
        inlineCiphertext: Schema.optional(Schema.String),
        inlinePlaintext: Schema.optional(Schema.String),
        blobStorageId: Schema.optional(Id("_storage")),
        byteLength: Schema.Number,
        payloadSha256: Schema.String,
        revokeSalt: Schema.String,
        revokeTokenHash: Schema.String,
        publicTitle: Schema.optional(Schema.String),
        publicProject: Schema.optional(Schema.String),
        publicStepCount: Schema.optional(Schema.Number),
        publicTurnCount: Schema.optional(Schema.Number),
        publicModelNames: Schema.optional(Schema.Array(Schema.String)),
        createdAtMs: Schema.Number,
        expiresAtMs: Schema.optional(Schema.Number),
      }),
      returns: () => sharedSessionSnapshotsTable.Doc,
      error: () => ShareErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getActiveShareInternal",
      args: () => ({
        shareId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(ActiveShareLookupSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteShareInternal",
      args: () => ({
        shareId: Schema.String,
      }),
      returns: () => RevokeShareCommitResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupExpiredSharesInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Struct({ deletedCount: Schema.Number }),
    }),
  );
