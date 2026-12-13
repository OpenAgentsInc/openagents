import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

export const PlaygroundCheckpointModelFamilySchema = Schema.Literals([
  "qwen4",
  "inkling2_mini",
  "inkling2_mini_base",
]);
export const PlaygroundCheckpointModeSchema = Schema.Literals(["chat", "completions"]);
export const PlaygroundCheckpointQuarantineStatusSchema = Schema.Literals([
  "verified",
  "quarantined",
  "pending",
]);
export const PlaygroundCheckpointSourceSchema = Schema.Literals([
  "stock",
  "org_registered",
  "company_alignment",
  "surgery_marketplace",
]);

export default Table.make(() =>
  Schema.Struct({
    checkpointId: Schema.String,
    displayId: Schema.String,
    orgId: Schema.String,
    name: Schema.String,
    description: Schema.optional(Schema.String),
    baseModel: Schema.String,
    modelFamily: PlaygroundCheckpointModelFamilySchema,
    mode: PlaygroundCheckpointModeSchema,
    rank: Schema.Number,
    gcsUri: Schema.String,
    sha256: Schema.String,
    manifestSig: Schema.optional(Schema.String),
    quarantineStatus: PlaygroundCheckpointQuarantineStatusSchema,
    source: PlaygroundCheckpointSourceSchema,
    createdAt: Schema.Number,
    updatedAtMs: Schema.Number,
  }),
)
  .index("by_org_checkpointId", ["orgId", "checkpointId"])
  .index("by_org_created", ["orgId", "createdAt"])
  .index("by_checkpointId", ["checkpointId"]);
