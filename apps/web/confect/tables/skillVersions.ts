import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Immutable skill versions (`skillv_`, `/v1/skills/{id}/versions`).
 */
export default Table.make(() =>
  Schema.Struct({
    skillVersionId: Schema.String,
    skillId: Schema.String,
    version: Schema.String,
    skillMd: Schema.String,
    filesManifestJson: Schema.String,
    allowedOperations: Schema.Array(Schema.String),
    hooksJson: Schema.optional(Schema.String),
    sha256: Schema.String,
    sizeBytes: Schema.Number,
    createdByAccountId: Schema.String,
    createdMs: Schema.Number,
  }),
)
  .index("by_skillVersionId", ["skillVersionId"])
  .index("by_skill_version", ["skillId", "version"]);
