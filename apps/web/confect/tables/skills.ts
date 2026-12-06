import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  MetadataRecordSchema,
  SkillOwnerScopeSchema,
} from "../shared/protocolPrimitives";

/**
 * Reusable custom and built-in skills (`skill_`, `/v1/skills` & `openagents.skill.v1`).
 */
export default Table.make(() =>
  Schema.Struct({
    skillId: Schema.String,
    ownerScope: SkillOwnerScopeSchema,
    ownerId: Schema.String,
    projectId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    name: Schema.String,
    displayTitle: Schema.String,
    description: Schema.String,
    latestVersion: Schema.String,
    category: Schema.optional(Schema.String),
    tags: Schema.Array(Schema.String),
    withdrawn: Schema.Boolean,
    metadata: Schema.optional(MetadataRecordSchema),
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_skillId", ["skillId"])
  .index("by_owner_name", ["ownerScope", "ownerId", "name"])
  .index("by_owner_updated", ["ownerScope", "ownerId", "updatedMs"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_team", ["teamId", "updatedMs"]);
