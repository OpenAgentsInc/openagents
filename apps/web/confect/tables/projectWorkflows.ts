import { Table } from "@confect/core";
import * as Schema from "effect/Schema";

/**
 * Durable multi-step workflow definitions scoped per project (#36 / WP-4.2).
 * Webhook secrets are stored only as salted SHA-256 digests (`webhookSecretHash`);
 * raw secrets are never persisted in client-readable metadata.
 */
export default Table.make(() =>
  Schema.Struct({
    workflowId: Schema.String,
    projectId: Schema.String,
    accountId: Schema.String,
    teamId: Schema.optional(Schema.String),
    name: Schema.String,
    version: Schema.Number,
    description: Schema.String,
    enabled: Schema.Boolean,
    concurrency: Schema.optional(Schema.Number),
    asksJson: Schema.String,
    triggersJson: Schema.String,
    webhookSecretHash: Schema.optional(Schema.String),
    definitionJson: Schema.String,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_workflowId", ["workflowId"])
  .index("by_project", ["projectId", "updatedMs"])
  .index("by_project_name_version", ["projectId", "name", "version"])
  .index("by_enabled", ["enabled", "updatedMs"]);
