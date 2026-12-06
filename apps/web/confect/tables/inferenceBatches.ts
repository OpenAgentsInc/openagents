import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  InferenceBatchStatusSchema,
  InferenceBatchWireFormatSchema,
} from "../shared/protocolPrimitives";

/**
 * Asynchronous model inference batches (`batch_`, `/v1/messages/batches` &
 * `/v1/responses/batches`).
 */
export default Table.make(() =>
  Schema.Struct({
    batchId: Schema.String,
    wireFormat: InferenceBatchWireFormatSchema,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    idempotencyKey: Schema.optional(Schema.String),
    status: InferenceBatchStatusSchema,
    processingCount: Schema.Number,
    succeededCount: Schema.Number,
    erroredCount: Schema.Number,
    canceledCount: Schema.Number,
    expiredCount: Schema.Number,
    createdMs: Schema.Number,
    expiresMs: Schema.Number,
    cancelInitiatedMs: Schema.optional(Schema.Number),
    endedMs: Schema.optional(Schema.Number),
    updatedMs: Schema.Number,
  }),
)
  .index("by_batchId", ["batchId"])
  .index("by_account_created", ["accountId", "createdMs"])
  .index("by_account_status", ["accountId", "status", "createdMs"])
  .index("by_account_idempotency", ["accountId", "idempotencyKey"])
  .index("by_status_expires", ["status", "expiresMs"]);
