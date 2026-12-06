import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ManagedAgentStatusSchema,
  MetadataRecordSchema,
  ResourceOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Saved Managed Agent definitions (`agent_`, `/v1/agents` & `openagents.agent.v1`).
 */
export default Table.make(() =>
  Schema.Struct({
    agentId: Schema.String,
    ownerScope: ResourceOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    name: Schema.String,
    description: Schema.optional(Schema.String),
    version: Schema.Number,
    model: Schema.String,
    effort: Schema.optional(Schema.String),
    inferenceGeo: Schema.optional(Schema.String),
    system: Schema.optional(Schema.String),
    toolsJson: Schema.String,
    skillsJson: Schema.String,
    mcpServersJson: Schema.String,
    multiagentJson: Schema.optional(Schema.String),
    autonomyJson: Schema.optional(Schema.String),
    forkedFromAgentId: Schema.optional(Schema.String),
    forkedFromVersion: Schema.optional(Schema.Number),
    metadata: Schema.optional(MetadataRecordSchema),
    status: ManagedAgentStatusSchema,
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
    archivedMs: Schema.optional(Schema.Number),
  }),
)
  .index("by_agentId", ["agentId"])
  .index("by_owner_updated", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_owner_name", ["ownerScope", "ownerId", "name"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"]);
