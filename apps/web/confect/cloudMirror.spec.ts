import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import cloudMirrorKeyRingsTable from "./_generated/tables/cloudMirrorKeyRings";
import cloudMirroredSessionsTable from "./_generated/tables/cloudMirroredSessions";

export const MirroredSessionLookupSchema = Schema.Struct({
  doc: cloudMirroredSessionsTable.Doc,
  blobUrl: Schema.NullOr(Schema.String),
});

export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalMutation({
      name: "generateMirrorUploadUrlInternal",
      args: () => ({}),
      returns: () => Schema.String,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertKeyRingInternal",
      args: () => ({
        ownerAccountId: Schema.String,
        keyEpoch: Schema.Number,
        wrappedKeyBase64Url: Schema.String,
        ivBase64Url: Schema.String,
        prfSaltBase64Url: Schema.String,
        credentialId: Schema.optional(Schema.String),
        updatedAtMs: Schema.Number,
      }),
      returns: () => cloudMirrorKeyRingsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getKeyRingInternal",
      args: () => ({
        ownerAccountId: Schema.String,
      }),
      returns: () => Schema.NullOr(cloudMirrorKeyRingsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertMirroredSessionInternal",
      args: () => ({
        ownerAccountId: Schema.String,
        originHostId: Schema.String,
        originSessionId: Schema.String,
        hostName: Schema.String,
        platform: Schema.String,
        harness: Schema.String,
        keyEpoch: Schema.Number,
        latestSeq: Schema.Number,
        updatedAtMs: Schema.Number,
        oa3eSummaryWire: Schema.String,
        inlineOa3eTranscriptWire: Schema.optional(Schema.String),
        transcriptBlobStorageId: Schema.optional(Id("_storage")),
        handoffCheckpointJson: Schema.optional(Schema.String),
      }),
      returns: () => cloudMirroredSessionsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMirroredSessionsInternal",
      args: () => ({
        ownerAccountId: Schema.String,
        originHostId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(cloudMirroredSessionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getMirroredSessionInternal",
      args: () => ({
        ownerAccountId: Schema.String,
        originHostId: Schema.String,
        originSessionId: Schema.String,
      }),
      returns: () => Schema.NullOr(MirroredSessionLookupSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "markContinuedConversationInternal",
      args: () => ({
        ownerAccountId: Schema.String,
        originHostId: Schema.String,
        originSessionId: Schema.String,
        continuedConversationId: Schema.String,
        updatedAtMs: Schema.Number,
      }),
      returns: () => Schema.Struct({ updated: Schema.Boolean }),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteMirroredSessionInternal",
      args: () => ({
        ownerAccountId: Schema.String,
        originHostId: Schema.String,
        originSessionId: Schema.String,
      }),
      returns: () => Schema.Struct({ deleted: Schema.Boolean }),
    }),
  );
