import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import streamDeltasTable from "./_generated/tables/streamDeltas";
import turnEventsTable from "./_generated/tables/turnEvents";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ApprovalStatusKind,
  CloudEventKind,
  CloudUsageSchema,
  ComputeKind,
  EncryptionTierSchema,
  StreamDeltaKind,
} from "./shared/schemas";

export class PayloadTooLargeError extends Schema.TaggedError<
  PayloadTooLargeError,
  { readonly brand: unique symbol }
>()("PayloadTooLargeError", {
  field: Schema.String,
  byteLength: Schema.Number,
  maxBytes: Schema.Number,
}) {}

export class InvalidEventComputeCostError extends Schema.TaggedError<
  InvalidEventComputeCostError,
  { readonly brand: unique symbol }
>()("InvalidEventComputeCostError", {
  compute: ComputeKind,
  costMsat: Schema.Number,
}) {}

export class EventConversationNotFoundError extends Schema.TaggedError<
  EventConversationNotFoundError,
  { readonly brand: unique symbol }
>()("EventConversationNotFoundError", {
  conversationId: Schema.String,
}) {}

export const CompactStreamDeltasResult = Schema.Struct({
  compactedDeltas: Schema.Number,
  createdEvents: Schema.Number,
  lastEventSeq: Schema.Number,
});

export default GroupSpec.make()
  .middleware(RequireAccount)
  .addFunction(
    FunctionSpec.publicMutation({
      name: "generateUploadUrl",
      returns: () => Schema.String,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getBlobUrl",
      args: () => ({ storageId: Id("_storage") }),
      returns: () => Schema.NullOr(Schema.String),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "appendEvent",
      args: () => ({
        conversationId: Schema.String,
        turnId: Schema.String,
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
        compute: Schema.optional(ComputeKind),
        model: Schema.optional(Schema.String),
        costMsat: Schema.optional(Schema.Number),
        sourceDevice: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
        usage: Schema.optional(Schema.NullOr(CloudUsageSchema)),
        stopReason: Schema.optional(Schema.String),
        createdMs: Schema.optional(Schema.Number),
      }),
      returns: () => turnEventsTable.Doc,
      error: () =>
        Schema.Union([
          PayloadTooLargeError,
          InvalidEventComputeCostError,
          EventConversationNotFoundError,
        ]),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listEvents",
      args: () => ({
        conversationId: Schema.String,
        afterSeq: Schema.optional(Schema.Number),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(turnEventsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "appendStreamDelta",
      args: () => ({
        conversationId: Schema.String,
        turnId: Schema.String,
        kind: StreamDeltaKind,
        text: Schema.String,
        deltaSeq: Schema.optional(Schema.Number),
        encryptionTier: Schema.optional(EncryptionTierSchema),
        keyEpoch: Schema.optional(Schema.Number),
        ciphertextEnvelope: Schema.optional(Schema.String),
        deviceId: Schema.optional(Schema.String),
        deviceOpSeq: Schema.optional(Schema.Number),
      }),
      returns: () => streamDeltasTable.Doc,
      error: () => PayloadTooLargeError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listStreamDeltas",
      args: () => ({
        turnId: Schema.String,
        afterDeltaSeq: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(streamDeltasTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "compactStreamDeltas",
      args: () => ({
        conversationId: Schema.String,
        turnId: Schema.String,
        compute: Schema.optional(ComputeKind),
        model: Schema.optional(Schema.String),
        sourceDevice: Schema.optional(Schema.String),
        workspace: Schema.optional(Schema.String),
      }),
      returns: () => CompactStreamDeltasResult,
      error: () => EventConversationNotFoundError,
    }),
  );
