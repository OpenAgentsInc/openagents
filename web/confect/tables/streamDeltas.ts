import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { StreamDeltaKind } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    conversationId: Schema.String,
    turnId: Schema.String,
    deltaSeq: Schema.Number,
    kind: StreamDeltaKind,
    text: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_turn_deltaSeq", ["accountId", "turnId", "deltaSeq"])
  .index("by_conv", ["accountId", "conversationId"])
  .index("by_created", ["createdMs"]);
