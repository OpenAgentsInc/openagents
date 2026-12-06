import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { InferenceBatchItemStatusSchema } from "../shared/protocolPrimitives";

/**
 * Per-request rows inside an `inferenceBatches` job (`/v1/messages/batches/{id}/results`).
 */
export default Table.make(() =>
  Schema.Struct({
    batchId: Schema.String,
    customId: Schema.String,
    itemIndex: Schema.Number,
    status: InferenceBatchItemStatusSchema,
    paramsJson: Schema.String,
    responseId: Schema.optional(Schema.String),
    resultJson: Schema.optional(Schema.String),
    errorJson: Schema.optional(Schema.String),
    costUsdMicros: Schema.optional(Schema.Number),
    updatedMs: Schema.Number,
  }),
)
  .index("by_batch_customId", ["batchId", "customId"])
  .index("by_batch_index", ["batchId", "itemIndex"])
  .index("by_batch_status", ["batchId", "status", "itemIndex"]);
