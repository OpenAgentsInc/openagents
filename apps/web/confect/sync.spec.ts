import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import syncOperationsTable from "./_generated/tables/syncOperations";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ApprovalStatusKind,
  CloudEventKind,
  CloudUsageSchema,
  ComputeKind,
  EncryptionTierSchema,
} from "./shared/schemas";

export class SyncConflictError extends Schema.TaggedError<
  SyncConflictError,
  { readonly brand: unique symbol }
>()("SyncConflictError", {
  operation: Schema.String,
  expectedDigest: Schema.String,
  actualDigest: Schema.String,
}) {}

export class InvalidSyncRequestError extends Schema.TaggedError<
  InvalidSyncRequestError,
  { readonly brand: unique symbol }
>()("InvalidSyncRequestError", {
  reason: Schema.String,
}) {}

export class DeviceRevokedError extends Schema.TaggedError<
  DeviceRevokedError,
  { readonly brand: unique symbol }
>()("DeviceRevokedError", {
  code: Schema.Literal("DEVICE_REVOKED"),
  deviceId: Schema.String,
  reason: Schema.String,
}) {}

export class EpochStaleError extends Schema.TaggedError<
  EpochStaleError,
  { readonly brand: unique symbol }
>()("EpochStaleError", {
  code: Schema.Literal("EPOCH_STALE"),
  providedEpoch: Schema.Number,
  minWriteEpoch: Schema.Number,
  currentEpoch: Schema.Number,
}) {}

export const SyncEventInputSchema = Schema.Struct({
  kind: CloudEventKind,
  text: Schema.optional(Schema.String),
  blobStorageId: Schema.optional(Id("_storage")),
  blobByteLength: Schema.optional(Schema.Number),
  toolId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgs: Schema.optional(Schema.String),
  diff: Schema.optional(Schema.String),
  failed: Schema.optional(Schema.Boolean),
  approvalStatus: Schema.optional(ApprovalStatusKind),
  ticket: Schema.optional(Schema.Number),
  question: Schema.optional(Schema.Boolean),
  options: Schema.optional(Schema.Array(Schema.String)),
  usage: Schema.optional(Schema.NullOr(CloudUsageSchema)),
  stopReason: Schema.optional(Schema.String),
  encryptionTier: Schema.optional(EncryptionTierSchema),
  keyEpoch: Schema.optional(Schema.Number),
  ciphertextEnvelope: Schema.optional(Schema.String),
  deviceId: Schema.optional(Schema.String),
  deviceOpSeq: Schema.optional(Schema.Number),
  createdMs: Schema.optional(Schema.Number),
});

export const CloudSyncReplySchema = Schema.Struct({
  schema: Schema.String,
  conversation: Schema.String,
  turn: Schema.String,
  revision: Schema.Number,
  lastEventSeq: Schema.Number,
  replayed: Schema.Boolean,
});

export default GroupSpec.make()
  .middleware(RequireAccount)
  .addFunction(
    FunctionSpec.publicMutation({
      name: "applySync",
      args: () => ({
        operation: Schema.String,
        conversation: Schema.String,
        turn: Schema.optional(Schema.String),
        title: Schema.optional(Schema.String),
        pinned: Schema.optional(Schema.Boolean),
        archived: Schema.optional(Schema.Boolean),
        compute: Schema.optional(ComputeKind),
        model: Schema.optional(Schema.String),
        costMsat: Schema.optional(Schema.Number),
        sourceDevice: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        userText: Schema.optional(Schema.String),
        output: Schema.optional(Schema.String),
        stopReason: Schema.optional(Schema.String),
        error: Schema.optional(Schema.String),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        keyEpoch: Schema.optional(Schema.Number),
        ciphertextEnvelope: Schema.optional(Schema.String),
        deviceId: Schema.optional(Schema.String),
        deviceOpSeq: Schema.optional(Schema.Number),
        events: Schema.optional(Schema.Array(SyncEventInputSchema)),
      }),
      returns: () => CloudSyncReplySchema,
      error: () =>
        Schema.Union([
          SyncConflictError,
          InvalidSyncRequestError,
          DeviceRevokedError,
          EpochStaleError,
        ]),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getOperation",
      args: () => ({ operation: Schema.String }),
      returns: () => Schema.NullOr(syncOperationsTable.Doc),
    }),
  );
