import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { RoutineRunStateSchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    runId: Schema.String,
    routineId: Schema.String,
    projectId: Schema.String,
    accountId: Schema.String,
    scheduledSlotUtc: Schema.Number,
    idempotencyKey: Schema.String,
    state: RoutineRunStateSchema,
    attempt: Schema.Number,
    maxAttempts: Schema.Number,
    leaseExpiresMs: Schema.Number,
    workId: Schema.optional(Schema.String),
    conversationId: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    receiptSummary: Schema.optional(Schema.String),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_runId", ["runId"])
  .index("by_idempotencyKey", ["idempotencyKey"])
  .index("by_routine_created", ["routineId", "createdMs"])
  .index("by_project_created", ["projectId", "createdMs"])
  .index("by_state_lease", ["state", "leaseExpiresMs"]);
