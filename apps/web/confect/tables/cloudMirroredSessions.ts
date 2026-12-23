import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "../_generated/id";

export default Table.make(() =>
  Schema.Struct({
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
    continuedConversationId: Schema.optional(Schema.String),
  }),
)
  .index("by_owner_origin", ["ownerAccountId", "originHostId", "originSessionId"])
  .index("by_owner_updated", ["ownerAccountId", "updatedAtMs"]);
