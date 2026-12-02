import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { RoutineOverlapPolicySchema } from "../shared/schemas";

export default Table.make(() =>
  Schema.Struct({
    routineId: Schema.String,
    projectId: Schema.String,
    name: Schema.String,
    scheduleLabel: Schema.String,
    cronExpression: Schema.String,
    timezone: Schema.String,
    prompt: Schema.String,
    enabled: Schema.Boolean,
    lastRunMs: Schema.optional(Schema.Number),
    nextRunMs: Schema.optional(Schema.Number),
    lastStatus: Schema.String,
    lastSpawnedConversationId: Schema.optional(Schema.String),
    misfireWindowMs: Schema.optional(Schema.Number),
    overlapPolicy: Schema.optional(RoutineOverlapPolicySchema),
    maxRetries: Schema.optional(Schema.Number),
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_routineId", ["routineId"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_enabled_nextRun", ["enabled", "nextRunMs"]);
