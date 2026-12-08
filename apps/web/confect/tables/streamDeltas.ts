import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { EncryptionTierSchema, StreamDeltaKind } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    conversationId: Schema.String,
    turnId: Schema.String,
    deltaSeq: Schema.Number,
    kind: StreamDeltaKind,
    text: Schema.String,
    encryptionTier: Schema.optional(EncryptionTierSchema),
    keyEpoch: Schema.optional(Schema.Number),
    ciphertextEnvelope: Schema.optional(Schema.String),
    deviceId: Schema.optional(Schema.String),
    deviceOpSeq: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
  }),
)
  .index("by_turn_deltaSeq", ["accountId", "turnId", "deltaSeq"])
  .index("by_conv", ["accountId", "conversationId"])
  .index("by_created", ["createdMs"]);
