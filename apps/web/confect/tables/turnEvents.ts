import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "../_generated/id";
import {
  ApprovalStatusKind,
  CloudEventKind,
  CloudUsageSchema,
  ComputeKind,
  EncryptionTierSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    conversationId: Schema.String,
    turnId: Schema.String,
    sequence: Schema.Number,
    kind: CloudEventKind,
    text: Schema.String,
    blobStorageId: Schema.optional(Id("_storage")),
    blobByteLength: Schema.optional(Schema.Number),
    toolId: Schema.String,
    toolName: Schema.String,
    toolArgs: Schema.String,
    diff: Schema.String,
    failed: Schema.Boolean,
    approvalStatus: ApprovalStatusKind,
    ticket: Schema.optional(Schema.Number),
    question: Schema.optional(Schema.Boolean),
    options: Schema.optional(Schema.Array(Schema.String)),
    compute: ComputeKind,
    model: Schema.String,
    costMsat: Schema.Number,
    sourceDevice: Schema.String,
    workspace: Schema.String,
    usage: Schema.NullOr(CloudUsageSchema),
    stopReason: Schema.String,
    encryptionTier: Schema.optional(EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    deviceOpSeq: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
  }),
)
  .index("by_conv_seq", ["accountId", "conversationId", "sequence"])
  .index("by_turn_seq", ["accountId", "turnId", "sequence"]);
