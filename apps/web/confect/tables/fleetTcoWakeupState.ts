import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const FleetWakeupActionSchema = Schema.Literals([
  "disarmed",
  "armed_emit",
  "armed_hold",
]);

export default Table.make(() =>
  Schema.Struct({
    stateKey: Schema.String,
    armed: Schema.Boolean,
    armedAtMs: Schema.NullOr(Schema.Number),
    lastAction: FleetWakeupActionSchema,
    currentTpuOverflowPct: Schema.Number,
    beaconEmitCount: Schema.Number,
    flexStartTriggerCount: Schema.Number,
    latestBeaconJson: Schema.NullOr(Schema.String),
    latestBeaconEventJson: Schema.NullOr(Schema.String),
    lastEvaluationJson: Schema.NullOr(Schema.String),
    updatedAtMs: Schema.Number,
  }),
).index("by_stateKey", ["stateKey"]);
