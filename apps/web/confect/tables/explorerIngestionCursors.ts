import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export default Table.make(() =>
  Schema.Struct({
    sourceId: Schema.String,
    lastEventCreatedAtSec: Schema.Number,
    lastEventId: Schema.NullOr(Schema.String),
    ch103SetDigest: Schema.NullOr(Schema.String),
    processedCount: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_sourceId", ["sourceId"])
  .index("by_updatedAtMs", ["updatedAtMs"]);
