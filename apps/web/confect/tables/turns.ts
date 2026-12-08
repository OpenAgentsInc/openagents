import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "../_generated/id";
import {
  ComputeKind,
  DurableTurnRequestSchema,
  EncryptionTierSchema,
  TurnCheckpointSnapshotSchema,
} from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    turnId: Schema.String,
    conversationId: Schema.String,
    ordinal: Schema.Number,
    operation: Schema.optional(Schema.String),
    digest: Schema.optional(Schema.String),
    state: Schema.Number,
    stopRequested: Schema.Boolean,
    request: DurableTurnRequestSchema,
    snapshot: TurnCheckpointSnapshotSchema,
    checkpointRef: Schema.optional(Schema.String),
    checkpointStorageId: Schema.optional(Id("_storage")),
    model: Schema.String,
    compute: ComputeKind,
    costMsat: Schema.Number,
    workspace: Schema.String,
    stopReason: Schema.String,
    error: Schema.String,
    encryptionTier: Schema.optional(EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    deviceOpSeq: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account_turnId", ["accountId", "turnId"])
  .index("by_turnId", ["turnId"])
  .index("by_conv_ordinal", ["accountId", "conversationId", "ordinal"])
  .index("by_conv_checkpointRef", ["accountId", "conversationId", "checkpointRef"])
  .index("by_recovery", ["state", "stopRequested", "updatedMs"])
  .index("by_updatedMs", ["updatedMs"]);
