import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const FleetBackendModelFamilySchema = Schema.Literals([
  "qwen4",
  "deepseek_v41",
  "deepseek_v41_maya",
  "deepseek_v41_uncensored",
  "inkling2_mini",
  "inkling2_mini_base",
]);

export default Table.make(() =>
  Schema.Struct({
    backendId: Schema.String,
    healthy: Schema.Boolean,
    activeSlots: Schema.optional(Schema.Number),
    maxSlots: Schema.optional(Schema.Number),
    queueDepth: Schema.optional(Schema.Number),
    p95TtftMs: Schema.optional(Schema.Number),
    wakingFromBackfill: Schema.optional(Schema.Boolean),
    asiaServeReady: Schema.optional(Schema.Boolean),
    warmLoras: Schema.optional(Schema.Array(Schema.String)),
    modelFamily: Schema.optional(FleetBackendModelFamilySchema),
    supportsCompletions: Schema.optional(Schema.Boolean),
    supportsVision: Schema.optional(Schema.Boolean),
    supportsDynamicLora: Schema.optional(Schema.Boolean),
    checkedAtMs: Schema.Number,
  }),
)
  .index("by_backendId", ["backendId"])
  .index("by_checkedAtMs", ["checkedAtMs"]);
