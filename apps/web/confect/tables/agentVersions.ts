import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import { MetadataRecordSchema } from "../shared/protocolPrimitives";

/**
 * Immutable version snapshots for Managed Agents (`/v1/agents/{id}/versions`).
 */
export default Table.make(() =>
  Schema.Struct({
    agentVersionId: Schema.String,
    agentId: Schema.String,
    version: Schema.Number,
    name: Schema.String,
    description: Schema.optional(Schema.String),
    model: Schema.String,
    effort: Schema.optional(Schema.String),
    inferenceGeo: Schema.optional(Schema.String),
    system: Schema.optional(Schema.String),
    toolsJson: Schema.String,
    skillsJson: Schema.String,
    mcpServersJson: Schema.String,
    multiagentJson: Schema.optional(Schema.String),
    autonomyJson: Schema.optional(Schema.String),
    metadata: Schema.optional(MetadataRecordSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_agentVersionId", ["agentVersionId"])
  .index("by_agent_version", ["agentId", "version"]);
